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
import { gradesheetsTable, linesShowingUnmet, type StoredLine } from '$lib/db/schema/gradesheets';
import { lessonNames, noLongerMet, type NoLongerMet } from '$lib/no-longer-met';
import {
	changedLessons,
	rejudged,
	standing,
	type FiledLesson,
	type LessonResult,
	type Rejudged,
	type Rejudging
} from '$lib/passing';
import type { Database } from '$lib/server/db';
import { filedLessons, storedGradesheets } from './gradesheets';

/** A request judged again, with what that changes among the gradesheets already stored. */
export type RequestRejudged = Rejudged & {
	/**
	 * The other lessons whose result is no longer the one stored, by gradesheet
	 * id, each with its result now. Never the lesson being filed, corrected or
	 * voided, which its own write saves.
	 */
	changed: Record<string, LessonResult>;
	/**
	 * The other lessons with a hidden line whose task is now met nowhere, by
	 * gradesheet id, each with its lines as they become (`linesShowingUnmet()`):
	 * that line a not observed one. Never the lesson being filed, corrected or
	 * voided.
	 */
	shown: Record<string, StoredLine[]>;
};

/** The lesson a filing, a correction or a void is of. */
function ownId(change: Rejudging): string {
	return 'filed' in change
		? change.filed.id
		: 'corrected' in change
			? change.corrected.id
			: change.voided;
}

/**
 * Whether a gradesheet is of a course its request has left (Change course):
 * a record only, counting towards nothing on the request now.
 */
export function leftCourse(
	sheet: { course: string },
	request: Pick<Enrollment, 'course'>
): boolean {
	return sheet.course !== request.course;
}

/**
 * What a correction or void of a gradesheet of a course the request has left
 * judges again: nothing. No lesson's result, no pass and no hidden line
 * changes, so the request is not written and no card move is stopped.
 */
export function rejudgedNothing(request: Pick<Enrollment, 'lessonPasses'>): RequestRejudged {
	return {
		results: {},
		passes: request.lessonPasses ?? {},
		lost: [],
		gained: [],
		changed: {},
		shown: {}
	};
}

/**
 * Judge a request again for a filing, a correction or a void (`rejudged()`),
 * and compare each other lesson's result and lines with what its gradesheet
 * stores. `filed` is the request's lessons not voided, as the caller already
 * read them; read here (`filedLessons()`) when left out.
 */
export async function rejudgeRequest(
	db: Database,
	request: Pick<Enrollment, 'id' | 'lessonPasses'>,
	change: Rejudging,
	filed?: readonly FiledLesson[]
): Promise<RequestRejudged> {
	const lessons = filed ?? (await filedLessons(db, request.id));
	const next = rejudged(lessons, change, request.lessonPasses ?? {});
	const own = ownId(change);
	const stored = await storedGradesheets(db, request.id);
	const changed = Object.fromEntries(
		Object.entries(next.results).filter(
			([id, result]) => id !== own && stored.has(id) && stored.get(id)!.result !== result
		)
	);
	const shown: Record<string, StoredLine[]> = {};
	for (const [id, unmet] of Object.entries(standing(changedLessons(lessons, change)).unmet)) {
		const sheet = stored.get(id);
		const lines = id !== own && sheet ? linesShowingUnmet(sheet.lines, unmet) : null;
		if (lines) shown[id] = lines;
	}
	return { ...next, changed, shown };
}

/**
 * What the void dialog or Correct warns of before a void or a correction
 * (`change`): each other lesson it would make Incomplete, and each task it
 * would leave met nowhere (`noLongerMet()`), named as the gradesheets copied
 * them. `filed` as `rejudgeRequest()` takes it.
 */
export async function noLongerMetBy(
	db: Database,
	request: Pick<Enrollment, 'id' | 'lessonPasses'>,
	change: Rejudging,
	filed?: readonly FiledLesson[]
): Promise<NoLongerMet[]> {
	const lessons = filed ?? (await filedLessons(db, request.id));
	const names = lessonNames(await storedGradesheets(db, request.id));
	return noLongerMet(lessons, change, request.lessonPasses ?? {}, names);
}

/**
 * The writes that keep the other lessons' stored results and lines right:
 * one update for each gradesheet in `changed` or `shown`, to go in the batch
 * of the write that changed them, each applying only under that write's
 * `guard`.
 *
 * A changed result, or a hidden line shown, puts the gradesheet's VATUSA
 * record behind (`vatusaUpdateSince`, from now unless it already was), since
 * VATUSA's notes carry both: only where VATUSA holds the record (`vatusaLive`:
 * not in test mode; a record id, not missing). One not filed yet is sent as
 * it now is by the filing job.
 */
export function resultWrites(
	db: Database,
	input: {
		enrollmentId: string;
		changed: Readonly<Record<string, LessonResult>>;
		/** `rejudgeRequest()`'s `shown`; none when left out. */
		shown?: Readonly<Record<string, StoredLine[]>>;
		guard: SQL;
		vatusaLive: boolean;
	},
	now: Date
) {
	const shown = input.shown ?? {};
	const ids = [...new Set([...Object.keys(input.changed), ...Object.keys(shown)])];
	return ids.map((id) =>
		db
			.update(gradesheetsTable)
			.set({
				...(id in input.changed ? { result: input.changed[id] } : {}),
				...(id in shown ? { lines: shown[id] } : {}),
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
 * checks that the gradesheet's went in (it is a revision on). A gradesheet of
 * the request's current course has its revision moved only here, with its
 * request's in the same step, so one found at the revision read just before
 * the batch can't be a revision on by another write while the request is
 * still where it was read.
 *
 * With no `enrollment` (a gradesheet of a course the request has left: a
 * record, counting towards nothing) the request is neither guarded nor
 * written, and only the gradesheet's own revision and voided mark are checked.
 */
export async function saveRejudged(
	db: Database,
	input: {
		id: string;
		revision: number;
		/** What the correction or the void sets on the gradesheet itself. */
		set: SQLiteUpdateSetSource<typeof gradesheetsTable>;
		/**
		 * The passes to keep, and the request's revision when they were worked out
		 * from it. Null for a gradesheet of a course the request has left: the
		 * request is then neither guarded nor written.
		 */
		enrollment: { revision: number; lessonPasses: Record<string, string> } | null;
		/** The other lessons' results where they changed (`rejudgeRequest()`'s `changed`). */
		results: Readonly<Record<string, LessonResult>>;
		/** The other lessons' lines where a hidden one is shown (`rejudgeRequest()`'s `shown`). */
		shown?: Readonly<Record<string, StoredLine[]>>;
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
	const requestAtRevision = input.enrollment
		? and(
				eq(enrollmentsTable.id, owner.enrollmentId),
				eq(enrollmentsTable.revision, input.enrollment.revision)
			)!
		: sql`1 = 1`;
	const requestAsRead = input.enrollment
		? sql`exists (select 1 from ${enrollmentsTable} where ${requestAtRevision})`
		: sql`1 = 1`;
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
			shown: input.shown,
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
		...(input.enrollment
			? [
					db
						.update(enrollmentsTable)
						.set({
							lessonPasses: input.enrollment.lessonPasses,
							revision: sql`${enrollmentsTable.revision} + 1`,
							updatedAt: now
						})
						.where(and(requestAtRevision, gradesheetWritten))
				]
			: [])
	] as unknown as Parameters<Database['batch']>[0])) as readonly unknown[];
	const saved = answers[others.length] as { id: string }[];
	return { saved: saved.length > 0 };
}
