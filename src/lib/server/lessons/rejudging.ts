/**
 * A request judged again, on the server: the one place a filing, a correction
 * and a void work out what the request's lessons and passes become
 * (`rejudgeRequest()`, over `rejudged()` in `$lib/passing`) and write it
 * (`resultWrites()` for the other lessons, in the writer's own batch;
 * `saveRejudged()`, the one guarded write a correction and a void share).
 *
 * `gradesheets.result` is the one source of a lesson's result: every write
 * that can change one goes through here, so the column is kept right and
 * every reader takes it as stored.
 */
import { and, eq, isNull, sql, type SQL } from 'drizzle-orm';
import type { SQLiteUpdateSetSource } from 'drizzle-orm/sqlite-core';
import { enrollmentsTable, type Enrollment } from '$lib/db/schema/enrollments';
import { gradesheetsTable } from '$lib/db/schema/gradesheets';
import {
	rejudged,
	type FiledLesson,
	type LessonResult,
	type Rejudged,
	type Rejudging
} from '$lib/passing';
import type { Database } from '$lib/server/db';
import { filedLessons, storedResults } from './gradesheets';

/** A request judged again, with what that changes among the gradesheets already stored. */
export type RequestRejudged = Rejudged & {
	/**
	 * The other lessons whose result is no longer the one stored, by gradesheet
	 * id, each with its result now. Never the lesson being filed, corrected or
	 * voided, which its own write saves.
	 */
	changed: Record<string, LessonResult>;
};

/**
 * Judge a request again for a filing, a correction or a void (`rejudged()`),
 * and compare each other lesson's result with the one its gradesheet stores.
 * `filed` is the request's lessons not voided, as the caller already read
 * them; read here (`filedLessons()`) when left out.
 */
export async function rejudgeRequest(
	db: Database,
	request: Pick<Enrollment, 'id' | 'lessonPasses'>,
	change: Rejudging,
	filed?: readonly FiledLesson[]
): Promise<RequestRejudged> {
	const lessons = filed ?? (await filedLessons(db, request.id));
	const next = rejudged(lessons, change, request.lessonPasses ?? {});
	const own =
		'filed' in change
			? change.filed.id
			: 'corrected' in change
				? change.corrected.id
				: change.voided;
	const stored = await storedResults(db, request.id);
	const changed = Object.fromEntries(
		Object.entries(next.results).filter(
			([id, result]) => id !== own && stored.has(id) && stored.get(id) !== result
		)
	);
	return { ...next, changed };
}

/**
 * The writes that keep the other lessons' stored results right: one update
 * for each gradesheet in `changed`, to go in the batch of the write that
 * changed them, each applying only under that write's `guard`.
 *
 * A changed result puts the gradesheet's VATUSA record behind
 * (`vatusaUpdateSince`, from now unless it already was), since VATUSA's notes
 * carry the result: only where VATUSA holds the record (`vatusaLive`: not in
 * test mode; a record id, not missing). One not filed yet is sent as it now
 * is by the filing job.
 */
export function resultWrites(
	db: Database,
	input: {
		enrollmentId: string;
		changed: Readonly<Record<string, LessonResult>>;
		guard: SQL;
		vatusaLive: boolean;
	},
	now: Date
) {
	return Object.entries(input.changed).map(([id, result]) =>
		db
			.update(gradesheetsTable)
			.set({
				result,
				...(input.vatusaLive
					? {
							vatusaUpdateSince: sql`case when ${gradesheetsTable.vatusaRecordId} is not null and ${gradesheetsTable.vatusaMissingAt} is null then coalesce(${gradesheetsTable.vatusaUpdateSince}, ${now.getTime()}) else ${gradesheetsTable.vatusaUpdateSince} end`
						}
					: {})
			})
			.where(
				and(
					eq(gradesheetsTable.id, id),
					eq(gradesheetsTable.enrollmentId, input.enrollmentId),
					isNull(gradesheetsTable.voidedAt),
					input.guard
				)
			)
	);
}

/**
 * Save a correction or a void of a gradesheet, made from `revision`: what it
 * sets on the gradesheet (`set`, with its revision moved on), the other
 * lessons' results and the request's passes, all in one step (a batch, which
 * D1 runs as one transaction). Every write applies only while the gradesheet
 * is still at that revision and not voided, and the request is still at the
 * revision its passes were read at. Otherwise (`saved: false`) nothing is
 * written: not the gradesheet, not another lesson's result, not the request.
 *
 * The gradesheets are written first and the request last, so each gradesheet
 * write checks the request's revision as it was read; the request's write then
 * checks that the gradesheet's went in (it is a revision on). A gradesheet's
 * revision moves only here, with its request's in the same step, so one found
 * at the revision read just before the batch can't be a revision on by another
 * write while the request is still where it was read.
 */
export async function saveRejudged(
	db: Database,
	input: {
		id: string;
		revision: number;
		/** What the correction or the void sets on the gradesheet itself. */
		set: SQLiteUpdateSetSource<typeof gradesheetsTable>;
		/** The passes to keep, and the request's revision when they were worked out from it. */
		enrollment: { revision: number; lessonPasses: Record<string, string> };
		/** The other lessons' results where they changed (`rejudgeRequest()`'s `changed`). */
		results: Readonly<Record<string, LessonResult>>;
		/** Whether VATUSA is being sent to: a changed result then puts its record behind. */
		vatusaLive: boolean;
	},
	now: Date
): Promise<{ saved: boolean }> {
	const owner = await db.query.gradesheetsTable.findFirst({
		columns: { enrollmentId: true, revision: true, voidedAt: true },
		where: eq(gradesheetsTable.id, input.id)
	});
	if (!owner || owner.revision !== input.revision || owner.voidedAt !== null) {
		return { saved: false };
	}

	const open = and(
		eq(gradesheetsTable.id, input.id),
		eq(gradesheetsTable.revision, input.revision),
		isNull(gradesheetsTable.voidedAt)
	)!;
	const requestAtRevision = and(
		eq(enrollmentsTable.id, owner.enrollmentId),
		eq(enrollmentsTable.revision, input.enrollment.revision)
	)!;
	const requestAsRead = sql`exists (select 1 from ${enrollmentsTable} where ${requestAtRevision})`;
	const stillOpen = sql`exists (select 1 from ${gradesheetsTable} where ${open})`;
	const gradesheetWritten = sql`exists (select 1 from ${gradesheetsTable} where ${and(
		eq(gradesheetsTable.id, input.id),
		eq(gradesheetsTable.revision, input.revision + 1)
	)})`;

	const others = resultWrites(
		db,
		{
			enrollmentId: owner.enrollmentId,
			changed: input.results,
			guard: sql`${stillOpen} and ${requestAsRead}`,
			vatusaLive: input.vatusaLive
		},
		now
	);
	const answers = (await db.batch([
		...others,
		db
			.update(gradesheetsTable)
			.set({ ...input.set, revision: sql`${gradesheetsTable.revision} + 1` })
			.where(and(open, requestAsRead))
			.returning({ id: gradesheetsTable.id }),
		db
			.update(enrollmentsTable)
			.set({
				lessonPasses: input.enrollment.lessonPasses,
				revision: sql`${enrollmentsTable.revision} + 1`,
				updatedAt: now
			})
			.where(and(requestAtRevision, gradesheetWritten))
	] as unknown as Parameters<Database['batch']>[0])) as readonly unknown[];
	const saved = answers[others.length] as { id: string }[];
	return { saved: saved.length > 0 };
}
