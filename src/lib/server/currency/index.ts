import { and, eq, gt, isNull, lt, notInArray } from 'drizzle-orm';
import type { Database } from '$lib/server/db';
import { certificationsTable } from '$lib/db/schema/certifications';
import {
	atcSessionChecksTable,
	atcSessionsTable,
	currencyExemptionsTable,
	currencyNoticesTable
} from '$lib/db/schema/currency';
import { CLOSED_ENROLLMENT_STATUSES, enrollmentsTable } from '$lib/db/schema/enrollments';
import { rosterMembersTable, type RosterMembership } from '$lib/db/schema/roster';
import { highestCertification } from '$lib/certifications';
import {
	hoursInQuarter,
	indyPositions,
	REQUIRED_HOURS,
	standingFor,
	type ControllingSession,
	type Quarter,
	type Standing
} from '$lib/currency';
import { getLiveCredentialsByCid } from '$lib/server/certifications';
import { CmsError } from '$lib/server/cms';
import { getCataloguePositions } from '$lib/server/cms/positions';
import { notifyDirect } from '$lib/server/notify';
import { parseFacilityJoin } from '$lib/server/roster/sync';

export { collectAtcSessions, type CollectResult } from './collect';
export { removeControllers, type RemovalResult } from './remove';

export type CurrencyRow = {
	cid: string;
	name: string;
	membership: RosterMembership;
	ratingShort: string;
	/** The certification they hold now, if any. */
	certification: string | null;
	/** Hours on Indy positions in the quarter; null while their sessions are unread. */
	hours: number | null;
	required: number;
	standing: Standing;
	/** Staff's note, when they are exempted (whatever their standing). */
	exemptionNote: string | null;
	/** Their sign-in email; null for someone who has never signed in here. */
	email: string | null;
	/** When they joined the ZID roster; null when nothing says. */
	joinedAt: Date | null;
	/** When staff last marked them emailed about this quarter. */
	emailedAt: Date | null;
	/** When the report's Discord message about this quarter last reached them. */
	messagedAt: Date | null;
};

export type CurrencyReport = {
	rows: CurrencyRow[];
	/** The CMS's positions could not be read, so no hours are counted. */
	positionsUnreadable: boolean;
	/** How many of the roster have had their sessions read, and the oldest read among them. */
	read: { members: number; checked: number; oldest: Date | null };
};

/**
 * Everyone on the roster now, with where each stands for the quarter.
 *
 * The roster, certifications, requests and exemptions are as they are now,
 * whichever quarter is asked for: nothing keeps what they were at its end.
 * Only the hours and the two dates an exemption reads (joined, first
 * certified) belong to the quarter.
 */
export async function getCurrencyReport(
	db: Database,
	env: Partial<Env> | undefined,
	quarter: Quarter
): Promise<CurrencyReport> {
	// Whole tables, grouped here: no `IN (...)` over the roster (D1's 100 parameters).
	const [members, sessions, checks, exemptions, live, grants, open, positions, notices] =
		await Promise.all([
			db
				// Not the whole row: `data` is VATUSA's full record of each member.
				.select({
					cid: rosterMembersTable.cid,
					firstName: rosterMembersTable.firstName,
					lastName: rosterMembersTable.lastName,
					ratingShort: rosterMembersTable.ratingShort,
					membership: rosterMembersTable.membership,
					email: rosterMembersTable.email,
					facilityJoinedAt: rosterMembersTable.facilityJoinedAt,
					rosterJoinedAt: rosterMembersTable.rosterJoinedAt
				})
				.from(rosterMembersTable)
				.where(isNull(rosterMembersTable.removedAt)),
			db
				.select()
				.from(atcSessionsTable)
				.where(
					and(
						gt(atcSessionsTable.endedAt, quarter.start),
						lt(atcSessionsTable.startedAt, quarter.end)
					)
				),
			db.select().from(atcSessionChecksTable),
			db.select().from(currencyExemptionsTable),
			getLiveCredentialsByCid(db),
			db
				.select({ cid: certificationsTable.cid, grantedAt: certificationsTable.grantedAt })
				.from(certificationsTable)
				.where(eq(certificationsTable.kind, 'certification')),
			db
				.select({ cid: enrollmentsTable.cid })
				.from(enrollmentsTable)
				.where(notInArray(enrollmentsTable.status, [...CLOSED_ENROLLMENT_STATUSES])),
			readPositions(env, db),
			db.select().from(currencyNoticesTable).where(eq(currencyNoticesTable.quarter, quarter.id))
		]);
	const noticeOf = new Map(notices.map((notice) => [notice.cid, notice]));

	const sessionsByCid = new Map<string, ControllingSession[]>();
	for (const session of sessions) {
		const list = sessionsByCid.get(session.cid);
		if (list) list.push(session);
		else sessionsByCid.set(session.cid, [session]);
	}
	const checkedAt = new Map(checks.map((check) => [check.cid, check.checkedAt]));
	const notes = new Map(exemptions.map((exemption) => [exemption.cid, exemption.note]));
	const firstCertifiedAt = new Map<string, Date>();
	for (const { cid, grantedAt } of grants) {
		const first = firstCertifiedAt.get(cid);
		if (!first || grantedAt < first) firstCertifiedAt.set(cid, grantedAt);
	}
	const withOpenRequest = new Set(open.map((row) => row.cid));

	const rows = members.map((member): CurrencyRow => {
		const certification = highestCertification(live.get(member.cid) ?? [])?.code ?? null;
		const hours =
			positions && checkedAt.has(member.cid)
				? hoursInQuarter(sessionsByCid.get(member.cid) ?? [], quarter, positions)
				: null;
		const joinedAt = joinedRoster(member);
		const exemptionNote = notes.get(member.cid) ?? null;

		return {
			cid: member.cid,
			name: `${member.firstName} ${member.lastName}`.trim() || member.cid,
			membership: member.membership,
			ratingShort: member.ratingShort,
			certification,
			hours,
			required: REQUIRED_HOURS[member.membership],
			standing: standingFor({
				quarter,
				membership: member.membership,
				hours,
				certified: certification !== null,
				firstCertifiedAt: firstCertifiedAt.get(member.cid) ?? null,
				openRequest: withOpenRequest.has(member.cid),
				joinedAt,
				exempted: exemptionNote !== null
			}),
			exemptionNote,
			email: member.email,
			joinedAt,
			emailedAt: noticeOf.get(member.cid)?.emailedAt ?? null,
			messagedAt: noticeOf.get(member.cid)?.messagedAt ?? null
		};
	});
	rows.sort((a, b) => a.name.localeCompare(b.name));

	const reads = members.flatMap((member) => checkedAt.get(member.cid) ?? []);
	return {
		rows,
		positionsUnreadable: positions === null,
		read: {
			members: members.length,
			checked: reads.length,
			oldest: reads.length ? new Date(Math.min(...reads.map((at) => at.getTime()))) : null
		}
	};
}

/** The positions that count, or null when the CMS gives none to count against. */
async function readPositions(
	env: Partial<Env> | undefined,
	db: Database
): Promise<Set<string> | null> {
	try {
		const positions = indyPositions(
			(await getCataloguePositions(env, db)).map((position) => position.callsign)
		);
		return positions.size > 0 ? positions : null;
	} catch (err) {
		if (err instanceof CmsError) return null;
		throw err;
	}
}

/**
 * When a member joined the ZID roster. A home controller's is VATUSA's
 * `facility_join` or the sync's own date, whichever is later (a visitor who
 * transferred in keeps the sync's older one). A visitor's is the sync's date
 * alone: their `facility_join` is their home facility's.
 */
function joinedRoster(member: {
	membership: RosterMembership;
	facilityJoinedAt: string | null;
	rosterJoinedAt: Date | null;
}): Date | null {
	if (member.membership !== 'home') return member.rosterJoinedAt;
	const facility = parseFacilityJoin(member.facilityJoinedAt);
	if (!facility) return member.rosterJoinedAt;
	return member.rosterJoinedAt && member.rosterJoinedAt > facility
		? member.rosterJoinedAt
		: facility;
}

/** The CIDs given that are on the roster now, each once. */
async function onRoster(db: Database, cids: readonly string[]): Promise<string[]> {
	const members = await db
		.select({ cid: rosterMembersTable.cid })
		.from(rosterMembersTable)
		.where(isNull(rosterMembersTable.removedAt));
	const active = new Set(members.map((member) => member.cid));
	return [...new Set(cids)].filter((cid) => active.has(cid));
}

/** Exempt these controllers, with one note; one already exempt gets the new note. */
export async function setExemptions(
	db: Database,
	cids: readonly string[],
	note: string,
	setBy: string,
	now = new Date()
): Promise<number> {
	const members = await onRoster(db, cids);
	for (const cid of members) {
		await db
			.insert(currencyExemptionsTable)
			.values({ cid, note, setBy, setAt: now })
			.onConflictDoUpdate({
				target: currencyExemptionsTable.cid,
				set: { note, setBy, setAt: now }
			});
	}
	return members.length;
}

/** Clear these controllers' exemptions; how many had one. */
export async function clearExemptions(db: Database, cids: readonly string[]): Promise<number> {
	let cleared = 0;
	for (const cid of new Set(cids)) {
		const rows = await db
			.delete(currencyExemptionsTable)
			.where(eq(currencyExemptionsTable.cid, cid))
			.returning({ cid: currencyExemptionsTable.cid });
		cleared += rows.length;
	}
	return cleared;
}

export type MessageResult = {
	sent: number;
	/** CIDs with no Discord account linked, so nothing was sent. */
	noAccount: string[];
	/** CIDs larry refused, or could not be reached for. */
	failed: string[];
};

/** Stamp one controller's notice for a quarter; a later one replaces the date. */
async function recordNotice(
	db: Database,
	quarterId: string,
	cid: string,
	by: 'emailedAt' | 'messagedAt',
	now: Date
): Promise<void> {
	await db
		.insert(currencyNoticesTable)
		.values({ quarter: quarterId, cid, [by]: now })
		.onConflictDoUpdate({
			target: [currencyNoticesTable.quarter, currencyNoticesTable.cid],
			set: { [by]: now }
		});
}

/**
 * Mark these controllers as emailed about a quarter. Staff send the email
 * themselves, so this is their word for it. How many were marked.
 */
export async function markEmailed(
	db: Database,
	quarterId: string,
	cids: readonly string[],
	now = new Date()
): Promise<number> {
	const members = await onRoster(db, cids);
	for (const cid of members) await recordNotice(db, quarterId, cid, 'emailedAt', now);
	return members.length;
}

/**
 * Message these controllers privately on Discord, through larry, each with the
 * same text, about a quarter. Only members on the roster now are messaged.
 * Each one it reaches is stamped for the quarter as it goes.
 */
export async function messageControllers(
	db: Database,
	env: Partial<Env> | undefined,
	quarterId: string,
	cids: readonly string[],
	text: string,
	now = new Date()
): Promise<MessageResult> {
	const result: MessageResult = { sent: 0, noAccount: [], failed: [] };
	for (const cid of await onRoster(db, cids)) {
		const outcome = await notifyDirect(env, cid, {
			title: 'Your controller currency at Indy Center',
			summary: text
		});
		if (outcome === 'sent') {
			result.sent += 1;
			await recordNotice(db, quarterId, cid, 'messagedAt', now);
		} else if (outcome === 'no-account') result.noAccount.push(cid);
		else result.failed.push(cid);
	}
	return result;
}
