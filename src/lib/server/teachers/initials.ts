/**
 * Teachers with their operating initials, which identity holds: members set
 * them on their Indy Center profile, and this app keeps no copy. **Everything
 * that needs a teacher's initials reads them here**, so the rule for a pair
 * two teachers share (`sharedInitials()` in `$lib/teachers.ts`) is applied the
 * same way everywhere, on every read.
 *
 * A teacher identity doesn't know (they have never signed in) has no initials.
 * One it couldn't be asked about is in `failed`, which is a different thing:
 * their pair is unknown, so a job that needs initials stops (`requireTeachers`)
 * and a form action refuses, rather than treat them as having none and write
 * a CID where initials belong. A page shows them without initials.
 */
import type { Database } from '$lib/server/db';
import { rosterMembersTable } from '$lib/db/schema/roster';
import { teachersTable, type Teacher } from '$lib/db/schema/teachers';
import { lookUpTeachers, type IdentityTeacher } from '$lib/server/discord/identity';
import { sharedInitials, type SharedInitials } from '$lib/teachers';

/** A form action's refusal, with a 503, while any teacher's lookup is failing. */
export const INITIALS_UNAVAILABLE =
	"Couldn't read initials from Indy Center sign-in. Try again in a few minutes.";

/** Thrown by `requireTeachers()`: a job that needs initials stops, and the next run retries. */
export class InitialsUnavailable extends Error {
	constructor(readonly failed: readonly string[]) {
		super(`${INITIALS_UNAVAILABLE_ERROR}${failed.join(', ')}`);
		this.name = 'InitialsUnavailable';
	}
}

const INITIALS_UNAVAILABLE_ERROR = 'Identity could not be asked for the initials of ';

/**
 * Whether a job's recorded error is an `InitialsUnavailable`. `job_health`
 * keeps only the message, so that is what there is to tell it by.
 */
export function isInitialsUnavailableError(message: string): boolean {
	return message.startsWith(INITIALS_UNAVAILABLE_ERROR);
}

type Answer = IdentityTeacher | 'unknown' | 'failed';

/**
 * Identity's answers by CID, kept for as long as the object is: one request,
 * or one cron run. Each CID is asked about once, failures included, so every
 * reader in a run sees the same answer.
 */
export type IdentityReads = { lookUp(cids: readonly string[]): Promise<Map<string, Answer>> };

export function identityReads(env: Partial<Env> | undefined): IdentityReads {
	const answers = new Map<string, Promise<Answer>>();

	return {
		async lookUp(cids) {
			const missing = [...new Set(cids)].filter((cid) => !answers.has(cid));
			if (missing.length > 0) {
				const lookup = lookUpTeachers(env, missing);
				for (const cid of missing) {
					answers.set(
						cid,
						lookup.then(
							({ known, unknown }) =>
								known.get(cid) ?? (unknown.includes(cid) ? 'unknown' : 'failed')
						)
					);
				}
			}
			const read = await Promise.all(
				cids.map(async (cid) => [cid, await answers.get(cid)!] as const)
			);
			return new Map(read);
		}
	};
}

/**
 * One request's reads, made on first use and kept on `locals`, so a page or an
 * action that reads teachers twice asks identity once.
 */
export function requestReads(event: {
	locals: App.Locals;
	platform?: { env?: Partial<Env> } | undefined;
}): IdentityReads {
	return (event.locals.identityReads ??= identityReads(event.platform?.env));
}

export type TeacherWithInitials = Omit<Teacher, 'initials'> & {
	/**
	 * The pair that means this teacher on cards, in TRK's lists and in their
	 * room's name: identity's, upper case. Null when they have none, when
	 * identity doesn't know them or couldn't be asked, and when an older teacher
	 * keeps the pair (`sharedInitials`). Null too for a former teacher whose pair
	 * a teacher on the roster now holds: the pair's cards are that teacher's.
	 */
	initials: string | null;
	/**
	 * What a label shows for them: `initials`, and for a former teacher their
	 * own pair in identity whoever holds it now. Never what a card is matched by.
	 */
	labelInitials: string | null;
	/** Set for the newer holder of a pair: the pair, and the CID of who keeps it. */
	sharedInitials: SharedInitials | null;
	/** Identity's preferred name, for their room. */
	preferredName: string | null;
	/** Identity's pronouns, for their students; null when not set or not read. */
	pronouns: string | null;
};

export type TeachersRead = {
	/** Every teacher, current and former. */
	teachers: TeacherWithInitials[];
	/** CIDs identity has no user for. */
	unknown: string[];
	/** CIDs identity couldn't be asked about this time. */
	failed: string[];
};

/**
 * Every teacher, current and former, with identity's initials: one lookup per
 * teacher not already in `reads`. Never throws for identity; see `failed`.
 *
 * Whole tables, never an `IN (...)` over CIDs (D1 allows 100 bound parameters).
 */
export async function readTeachers(db: Database, reads: IdentityReads): Promise<TeachersRead> {
	const [rows, joined] = await Promise.all([
		db.select().from(teachersTable),
		db
			.select({
				cid: rosterMembersTable.cid,
				facilityJoinedAt: rosterMembersTable.facilityJoinedAt
			})
			.from(rosterMembersTable)
	]);
	const answers = await reads.lookUp(rows.map((row) => row.cid));
	const facilityJoinedAt = new Map(joined.map((row) => [row.cid, row.facilityJoinedAt]));

	const identity = (cid: string) => {
		const answer = answers.get(cid);
		return typeof answer === 'object' ? answer : null;
	};
	const pairOf = (cid: string) => identity(cid)?.initials?.toUpperCase() ?? null;

	const shared = sharedInitials(
		rows.map((row) => ({
			cid: row.cid,
			initials: pairOf(row.cid),
			joinedAt: row.joinedAt,
			removedAt: row.removedAt,
			facilityJoinedAt: facilityJoinedAt.get(row.cid) ?? null
		}))
	);

	// A former teacher keeps their own pair for labels, and is matched by it
	// only while nobody on the roster holds it.
	const onRoster = new Set(
		rows.filter((row) => row.removedAt === null).map((row) => pairOf(row.cid))
	);

	return {
		teachers: rows.map((row) => {
			const held = shared.get(row.cid) ?? null;
			const pair = pairOf(row.cid);
			const initials = held || (row.removedAt !== null && onRoster.has(pair)) ? null : pair;
			return {
				...row,
				initials,
				labelInitials: row.removedAt === null ? initials : pair,
				sharedInitials: held,
				preferredName: identity(row.cid)?.preferredName ?? null,
				pronouns: identity(row.cid)?.pronouns ?? null
			};
		}),
		unknown: rows.filter((row) => answers.get(row.cid) === 'unknown').map((row) => row.cid),
		failed: rows.filter((row) => answers.get(row.cid) === 'failed').map((row) => row.cid)
	};
}

/**
 * Every teacher with their initials, for a job that matches or writes by
 * them. Throws `InitialsUnavailable` when any lookup failed.
 */
export async function requireTeachers(
	db: Database,
	reads: IdentityReads
): Promise<TeacherWithInitials[]> {
	const read = await readTeachers(db, reads);
	if (read.failed.length > 0) throw new InitialsUnavailable(read.failed);
	return read.teachers;
}

/**
 * Someone currently on the teacher roster, with their initials: who is acting
 * on `/teach`. `unavailable` is true when any teacher's lookup failed, theirs
 * or another's: an action then refuses (`INITIALS_UNAVAILABLE`), because who a
 * card names can't be told.
 */
export async function readActiveTeacher(
	db: Database,
	reads: IdentityReads,
	cid: string
): Promise<{ teacher: TeacherWithInitials | null; unavailable: boolean }> {
	const { teachers, failed } = await readTeachers(db, reads);
	return {
		teacher: teachers.find((row) => row.cid === cid && row.removedAt === null) ?? null,
		unavailable: failed.length > 0
	};
}
