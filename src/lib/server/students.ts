import { and, desc, eq, isNull, like, notInArray, or, sql } from 'drizzle-orm';
import type { Database } from '$lib/server/db';
import { CLOSED_ENROLLMENT_STATUSES, enrollmentsTable } from '$lib/db/schema/enrollments';
import { rosterMembersTable } from '$lib/db/schema/roster';
import { findCredential, highestCertification } from '$lib/certifications';
import { getLiveCredentialsByCid } from '$lib/server/certifications';
import { ROSTER_SEARCH_LIMIT, searchRosterMembers } from '$lib/server/roster';

/** A request that is still going: its course and where it stands. */
export type OpenRequest = { course: string; status: string };

/** One row of `/students`. */
export type Student = {
	cid: string;
	name: string;
	/** Null for someone off the roster whose request recorded none. */
	rating: string | null;
	/** `null` is someone who is not on the roster. */
	membership: 'home' | 'visiting' | null;
	certification: string | null;
	endorsements: string[];
	open: OpenRequest | null;
};

export type StudentSearch = {
	/** Roster matches first, then anyone off the roster with a request. */
	students: Student[];
	/** How many of `students` have an open request, before the chip filters. */
	openCount: number;
	/** The roster matches hit the cap, so there may be more. */
	truncated: boolean;
};

/**
 * Everyone `/students` can find: the active roster by CID or name (the first
 * `ROSTER_SEARCH_LIMIT`), and anyone with a request, open or closed, who is not
 * on it, by CID or the name they submitted.
 *
 * Whole-table reads of the open requests and live credentials, grouped in
 * memory: an `IN (...)` over CIDs would break D1's 100-parameter limit.
 */
export async function searchStudents(
	db: Database,
	query: string,
	onlyOpen: boolean
): Promise<StudentSearch> {
	const trimmed = query.trim();

	const [members, offRoster, openRows, credentialsByCid] = await Promise.all([
		searchRosterMembers(db, trimmed),
		findOffRoster(db, trimmed),
		db
			.select()
			.from(enrollmentsTable)
			.where(
				and(
					isNull(enrollmentsTable.withdrawnAt),
					notInArray(enrollmentsTable.status, [...CLOSED_ENROLLMENT_STATUSES])
				)
			)
			.orderBy(desc(enrollmentsTable.createdAt)),
		getLiveCredentialsByCid(db)
	]);

	// Newest first, so the first one seen for a CID is the one shown.
	const openByCid = new Map<string, OpenRequest>();
	for (const row of openRows) {
		if (!openByCid.has(row.cid)) openByCid.set(row.cid, { course: row.course, status: row.status });
	}

	const holds = (cid: string) => {
		const held = credentialsByCid.get(cid) ?? [];
		return {
			certification: highestCertification(held)?.code ?? null,
			endorsements: held.filter((code) => findCredential(code)?.kind === 'endorsement').sort()
		};
	};

	const students: Student[] = [
		...members.map((member) => ({
			cid: member.cid,
			name: `${member.firstName} ${member.lastName}`.trim(),
			rating: member.ratingShort,
			membership: member.membership === 'home' ? ('home' as const) : ('visiting' as const),
			...holds(member.cid),
			open: openByCid.get(member.cid) ?? null
		})),
		...offRoster.map((row) => ({
			cid: row.cid,
			name: row.name,
			rating: row.rating,
			membership: null,
			...holds(row.cid),
			open: openByCid.get(row.cid) ?? null
		}))
	];

	return {
		students: onlyOpen ? students.filter((student) => student.open) : students,
		openCount: students.filter((student) => student.open).length,
		truncated: members.length === ROSTER_SEARCH_LIMIT
	};
}

/**
 * People with a request who are not on the active roster, matched by CID or the
 * name the request was filed under. One per CID, from their newest request.
 */
async function findOffRoster(db: Database, query: string) {
	const rows = await db
		.select({
			cid: enrollmentsTable.cid,
			name: enrollmentsTable.submittedName,
			rating: enrollmentsTable.submittedRating
		})
		.from(enrollmentsTable)
		.leftJoin(
			rosterMembersTable,
			and(eq(rosterMembersTable.cid, enrollmentsTable.cid), isNull(rosterMembersTable.removedAt))
		)
		.where(
			and(
				isNull(rosterMembersTable.cid),
				or(
					like(enrollmentsTable.cid, `%${query}%`),
					like(enrollmentsTable.submittedName, `%${query}%`)
				)
			)
		)
		.orderBy(desc(enrollmentsTable.createdAt), sql`${enrollmentsTable.cid}`);

	const byCid = new Map<string, (typeof rows)[number]>();
	for (const row of rows) if (!byCid.has(row.cid)) byCid.set(row.cid, row);
	return [...byCid.values()].sort((a, b) => a.name.localeCompare(b.name));
}
