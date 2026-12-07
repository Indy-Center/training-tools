import {
	and,
	desc,
	eq,
	exists,
	gt,
	isNull,
	like,
	notInArray,
	or,
	sql,
	type SQL
} from 'drizzle-orm';
import { alias, unionAll, type SQLiteColumn } from 'drizzle-orm/sqlite-core';
import type { Database } from '$lib/server/db';
import { CLOSED_ENROLLMENT_STATUSES, enrollmentsTable } from '$lib/db/schema/enrollments';
import { rosterMembersTable } from '$lib/db/schema/roster';
import { findCredential, highestCertification } from '$lib/certifications';
import { getLiveCredentialsByCid } from '$lib/server/certifications';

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

/** How many students `/students` shows to a page. */
export const STUDENTS_PER_PAGE = 50;

export type StudentSearch = {
	/** The page shown: roster matches first, then anyone off the roster with a request. */
	students: Student[];
	/** The page shown, from 1: the one asked for, or the last if that is past the end. */
	page: number;
	/** At least 1, so an empty list is page 1 of 1. */
	pageCount: number;
	/** How many match, after the chip filters. */
	total: number;
	/** How many match with an open request, before the chip filters. */
	openCount: number;
};

/**
 * Everyone `/students` can find, a page at a time: the active roster by CID or
 * name, and anyone with a request, open or closed, who is not on it, by CID or
 * the name they submitted. `page` is from 1; past the end gives the last page.
 *
 * Matching and paging are SQL (`LIKE`, `LIMIT`/`OFFSET`), so the queries bind a
 * handful of parameters however many match: an `IN (...)` over CIDs would break
 * D1's 100-parameter limit. The open requests and live credentials shown on the
 * page are whole-table reads, grouped in memory, for the same reason.
 *
 * DEV-115 also asks for search by operating initials. Identity can be asked for
 * one member by CID but not searched by initials, and the roster mirror holds
 * none. CID and name until that changes.
 */
export async function searchStudents(
	db: Database,
	query: string,
	onlyOpen: boolean,
	page: number
): Promise<StudentSearch> {
	const matches = db.$with('matches').as(matchesFor(db, query.trim()));

	const [counts] = await db
		.with(matches)
		.select({
			all: sql<number>`count(*)`,
			open: sql<number>`coalesce(sum(${matches.hasOpen}), 0)`
		})
		.from(matches);
	const total = onlyOpen ? counts.open : counts.all;
	const pageCount = Math.max(1, Math.ceil(total / STUDENTS_PER_PAGE));
	const current = Math.min(Math.max(1, page), pageCount);

	const [rows, openRows, credentialsByCid] = await Promise.all([
		db
			.with(matches)
			.select()
			.from(matches)
			.where(onlyOpen ? sql`${matches.hasOpen} = 1` : undefined)
			.orderBy(
				sql`${matches.offRoster}, ${matches.sortFirst}, ${matches.sortSecond}, ${matches.cid}`
			)
			.limit(STUDENTS_PER_PAGE)
			.offset((current - 1) * STUDENTS_PER_PAGE),
		db
			.select()
			.from(enrollmentsTable)
			.where(isOpen(enrollmentsTable))
			.orderBy(desc(enrollmentsTable.createdAt)),
		getLiveCredentialsByCid(db)
	]);

	// Newest first, so the first one seen for a CID is the one shown.
	const openByCid = new Map<string, OpenRequest>();
	for (const row of openRows) {
		if (!openByCid.has(row.cid)) openByCid.set(row.cid, { course: row.course, status: row.status });
	}

	const students: Student[] = rows.map((row) => {
		const held = credentialsByCid.get(row.cid) ?? [];
		return {
			cid: row.cid,
			name: row.name,
			rating: row.rating,
			membership: row.membership,
			certification: highestCertification(held)?.code ?? null,
			endorsements: held.filter((code) => findCredential(code)?.kind === 'endorsement').sort(),
			open: openByCid.get(row.cid) ?? null
		};
	});

	return { students, page: current, pageCount, total, openCount: counts.open };
}

/** A request still going: neither withdrawn nor at a closed status. */
function isOpen(requests: { withdrawnAt: SQLiteColumn; status: SQLiteColumn }) {
	return and(
		isNull(requests.withdrawnAt),
		notInArray(requests.status, [...CLOSED_ENROLLMENT_STATUSES])
	);
}

/** 1 when `cid` has a request still going, else 0. */
function hasOpenRequest(db: Database, cid: SQLiteColumn) {
	const open = alias(enrollmentsTable, 'open_request');
	const any = db
		.select({ one: sql`1` })
		.from(open)
		.where(and(eq(open.cid, cid), isOpen(open)));
	return sql<number>`case when ${exists(any)} then 1 else 0 end`;
}

/**
 * Every match, one row per CID, in the shape the page sorts and pages: active
 * roster members by CID or name, then people off it with a request, by CID or
 * the name on their newest matching request (that request's name and rating
 * shown). An empty query matches everyone.
 */
function matchesFor(db: Database, query: string) {
	const pattern = `%${query}%`;
	const roster = rosterMembersTable;
	const requests = enrollmentsTable;
	const newer = alias(enrollmentsTable, 'newer_request');
	const active = alias(rosterMembersTable, 'active_member');

	const rosterMatches: SQL | undefined = query
		? or(
				like(roster.cid, pattern),
				like(roster.firstName, pattern),
				like(roster.lastName, pattern),
				// So "Jo Rivera" matches, which neither name column does alone.
				like(sql`${roster.firstName} || ' ' || ${roster.lastName}`, pattern)
			)
		: undefined;
	const requestMatches = (table: { cid: SQLiteColumn; submittedName: SQLiteColumn }) =>
		query ? or(like(table.cid, pattern), like(table.submittedName, pattern)) : undefined;

	const onRoster = db
		.select({
			cid: sql<string>`${roster.cid}`.as('cid'),
			name: sql<string>`trim(${roster.firstName} || ' ' || ${roster.lastName})`.as('name'),
			rating: sql<string | null>`${roster.ratingShort}`.as('rating'),
			membership: sql<
				'home' | 'visiting' | null
			>`case when ${roster.membership} = 'home' then 'home' else 'visiting' end`.as('membership'),
			offRoster: sql<number>`0`.as('off_roster'),
			sortFirst: sql<string>`${roster.lastName}`.as('sort_first'),
			sortSecond: sql<string>`${roster.firstName}`.as('sort_second'),
			hasOpen: hasOpenRequest(db, roster.cid).as('has_open')
		})
		.from(roster)
		.where(and(isNull(roster.removedAt), rosterMatches));

	// One row per CID: the newest matching request, with none newer that matches.
	const newerMatching = db
		.select({ one: sql`1` })
		.from(newer)
		.where(
			and(
				eq(newer.cid, requests.cid),
				or(
					gt(newer.createdAt, requests.createdAt),
					and(eq(newer.createdAt, requests.createdAt), gt(newer.id, requests.id))
				),
				requestMatches(newer)
			)
		);

	const offRoster = db
		.select({
			cid: sql<string>`${requests.cid}`.as('cid'),
			name: sql<string>`${requests.submittedName}`.as('name'),
			rating: sql<string | null>`${requests.submittedRating}`.as('rating'),
			membership: sql<'home' | 'visiting' | null>`null`.as('membership'),
			offRoster: sql<number>`1`.as('off_roster'),
			sortFirst: sql<string>`${requests.submittedName}`.as('sort_first'),
			sortSecond: sql<string>`''`.as('sort_second'),
			hasOpen: hasOpenRequest(db, requests.cid).as('has_open')
		})
		.from(requests)
		.leftJoin(active, and(eq(active.cid, requests.cid), isNull(active.removedAt)))
		.where(and(isNull(active.cid), requestMatches(requests), sql`not ${exists(newerMatching)}`));

	return unionAll(onRoster, offRoster);
}
