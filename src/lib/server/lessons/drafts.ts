/**
 * Lesson drafts: a lesson a teacher has started and not yet filed or
 * discarded (`lesson_drafts`). The one place that writes them.
 */
import {
	and,
	eq,
	exists,
	getTableColumns,
	inArray,
	isNotNull,
	isNull,
	not,
	or,
	sql,
	type SQL
} from 'drizzle-orm';
import type { Database } from '$lib/server/db';
import {
	gradesheetsTable,
	type InsertGradesheet,
	type StoredLine
} from '$lib/db/schema/gradesheets';
import { lessonDraftsTable, type LessonDraft } from '$lib/db/schema/lessons';
import { enrollmentsTable } from '$lib/db/schema/enrollments';
import { rosterMembersTable } from '$lib/db/schema/roster';
import type { Setup } from '$lib/lesson-setup';
import type { DraftContent, PlanAsStarted } from '$lib/lesson-draft';
import type { LessonResult } from '$lib/passing';
import { resultWrites } from './rejudging';

/**
 * Delete the drafts of requests closed for good: completed, withdrawn, or
 * removed and not restorable. With `enrollmentId`, only that request's.
 * Whoever started them, they go: nothing is kept. How many went.
 *
 * Run where a request closes (a card read back, a withdrawal, Close for good)
 * and by the `lesson drafts` job, which catches restore windows that ran out.
 */
export async function deleteClosedDrafts(db: Database, enrollmentId?: string): Promise<number> {
	const closed = db
		.select({ id: enrollmentsTable.id })
		.from(enrollmentsTable)
		.where(and(enrollmentId ? eq(enrollmentsTable.id, enrollmentId) : undefined, closedForGood()));
	const deleted = await db
		.delete(lessonDraftsTable)
		.where(inArray(lessonDraftsTable.enrollmentId, closed))
		.returning({ id: lessonDraftsTable.id });
	return deleted.length;
}

/**
 * Closed for good, as a condition on `enrollments`. A roster removal in its
 * restore window is not (decisions/0037), and neither is a card read back as
 * Removed before its window is opened while its student is off the home
 * roster and not kept in line: that is how a roster removal looks between
 * moving the card and stamping the row (`processRosterRemovals()`).
 */
function closedForGood(): SQL {
	const offHomeRoster = exists(
		sql`(select 1 from ${rosterMembersTable} where ${rosterMembersTable.cid} = ${enrollmentsTable.cid} and ${rosterMembersTable.leftHomeAt} is not null)`
	);
	const removalBeingMade = and(isNull(enrollmentsTable.keptInLineAt), offHomeRoster)!;
	return or(
		inArray(enrollmentsTable.status, ['completed', 'withdrawn']),
		and(
			eq(enrollmentsTable.status, 'removed'),
			or(
				isNotNull(enrollmentsTable.restoreClosedAt),
				and(isNull(enrollmentsTable.rosterRemovedAt), not(removalBeingMade))
			)
		)
	)!;
}

/** A teacher's open drafts: which request, and the code of the lesson plan as it was started. */
export async function teacherDrafts(
	db: Database,
	teacherCid: string
): Promise<{ id: string; enrollmentId: string; planCode: string | null }[]> {
	const rows = await db
		.select({
			id: lessonDraftsTable.id,
			enrollmentId: lessonDraftsTable.enrollmentId,
			planAsStarted: lessonDraftsTable.planAsStarted
		})
		.from(lessonDraftsTable)
		.where(eq(lessonDraftsTable.teacherCid, teacherCid));
	return rows.map(({ id, enrollmentId, planAsStarted }) => ({
		id,
		enrollmentId,
		planCode: planAsStarted?.plan.code ?? null
	}));
}

/**
 * A request's open drafts, oldest first: who has each open, and its lesson
 * plan (by code as it was started, else its id). Never their content, which
 * only their teacher sees.
 */
export async function openDraftsOf(
	db: Database,
	enrollmentId: string
): Promise<{ id: string; teacherCid: string; planId: string; planCode: string | null }[]> {
	const rows = await db
		.select({
			id: lessonDraftsTable.id,
			teacherCid: lessonDraftsTable.teacherCid,
			planId: lessonDraftsTable.lessonPlanId,
			planAsStarted: lessonDraftsTable.planAsStarted
		})
		.from(lessonDraftsTable)
		.where(eq(lessonDraftsTable.enrollmentId, enrollmentId))
		.orderBy(lessonDraftsTable.startedAt, lessonDraftsTable.id);
	return rows.map(({ planAsStarted, ...draft }) => ({
		...draft,
		planCode: planAsStarted?.plan.code ?? null
	}));
}

/**
 * Discard a request's open draft by its id, whoever's it is and at whatever
 * revision: a training admin's discard, which never sees its content. One
 * delete, so a draft is either discarded whole or filed whole (`fileDraft()`
 * deletes it in the same batch as it saves the gradesheet). The draft as it
 * was, or null when it is not open on this request: filed or discarded
 * already, or another request's.
 */
export async function discardOpenDraft(
	db: Database,
	id: string,
	enrollmentId: string
): Promise<LessonDraft | null> {
	const deleted = await db
		.delete(lessonDraftsTable)
		.where(and(eq(lessonDraftsTable.id, id), eq(lessonDraftsTable.enrollmentId, enrollmentId)))
		.returning();
	return deleted[0] ?? null;
}

/** What a save came to: saved at a new revision, refused as stale, or no such draft of theirs. */
export type SaveResult = { saved: true; revision: number } | { saved: false; stale: boolean };

/**
 * Save what the teacher has done in their draft, made from `revision`. It is
 * refused (`stale`) when the draft has been saved since, from another tab, so
 * nothing overwrites a newer save; each save it takes moves the revision on
 * by one. Not saved, and not stale, when the draft is gone or not theirs.
 */
export async function saveDraft(
	db: Database,
	input: { id: string; teacherCid: string; revision: number; content: DraftContent },
	now: Date
): Promise<SaveResult> {
	const saved = await db
		.update(lessonDraftsTable)
		.set({
			content: input.content,
			revision: sql`${lessonDraftsTable.revision} + 1`,
			updatedAt: now
		})
		.where(
			and(
				eq(lessonDraftsTable.id, input.id),
				eq(lessonDraftsTable.teacherCid, input.teacherCid),
				eq(lessonDraftsTable.revision, input.revision)
			)
		)
		.returning({ revision: lessonDraftsTable.revision });
	if (saved.length > 0) return { saved: true, revision: saved[0].revision };

	const draft = await getDraft(db, input.id);
	return { saved: false, stale: draft?.teacherCid === input.teacherCid };
}

/** Discard a teacher's draft: deleted, nothing kept. Whether there was one of theirs to delete. */
export async function discardDraft(db: Database, id: string, teacherCid: string): Promise<boolean> {
	const deleted = await db
		.delete(lessonDraftsTable)
		.where(and(eq(lessonDraftsTable.id, id), eq(lessonDraftsTable.teacherCid, teacherCid)))
		.returning({ id: lessonDraftsTable.id });
	return deleted.length > 0;
}

/**
 * What filing came to: filed, refused as stale, or no such draft of theirs.
 * `saved` is whether this call saved the gradesheet, and not an earlier File
 * of the same draft: what is done once per gradesheet goes by it.
 */
export type FileResult = { filed: true; saved: boolean } | { filed: false; stale: boolean };

/**
 * File a teacher's draft, made from `revision`: its gradesheet is saved, the
 * request's other lessons whose result it changes are given their new one
 * (`resultWrites()` in `./rejudging`), the request's passes and next lesson
 * plan are kept, and the draft is deleted,
 * all in one step (a batch, which D1 runs as one transaction), and each only
 * while the draft is still at that revision and the request is still at the
 * revision its passes were read at (each filing, void and correction moves
 * it on). So a draft changed since, from another tab, or a request changed by
 * another filing or a void, is refused (`stale`) with nothing written.
 *
 * The gradesheet takes the draft's id, so filing the same draft twice makes
 * one: the second finds the draft gone and its gradesheet there, and is
 * `filed` too.
 */
export async function fileDraft(
	db: Database,
	input: {
		id: string;
		teacherCid: string;
		revision: number;
		/** The gradesheet to save; its id is the draft's. */
		gradesheet: Omit<InsertGradesheet, 'id'>;
		/** What the request keeps: the plans passed, and the next lesson plan. */
		enrollment: {
			id: string;
			/** The request's revision when its passes were read; the write is refused if it has moved. */
			revision: number;
			lessonPasses: Record<string, string>;
			nextLessonPlanId: string | null;
		};
		/** The request's other lessons whose result this filing changes (`rejudgeRequest()`'s `changed`). */
		results: Readonly<Record<string, LessonResult>>;
		/** The other lessons' lines where a hidden one is shown (`rejudgeRequest()`'s `shown`). */
		shown?: Readonly<Record<string, StoredLine[]>>;
		/** Whether VATUSA is being sent to: a changed result then puts its record behind. */
		vatusaLive: boolean;
	},
	now: Date
): Promise<FileResult> {
	const atRevision = and(
		eq(lessonDraftsTable.id, input.id),
		eq(lessonDraftsTable.teacherCid, input.teacherCid),
		eq(lessonDraftsTable.revision, input.revision)
	)!;
	// Only while the request's passes are as they were read: a filing or a void
	// that landed since would otherwise be written over.
	const requestAtRevision = and(
		eq(enrollmentsTable.id, input.enrollment.id),
		eq(enrollmentsTable.revision, input.enrollment.revision)
	)!;
	const stillAtRevision = sql`exists (select 1 from ${lessonDraftsTable} where ${atRevision}) and exists (select 1 from ${enrollmentsTable} where ${requestAtRevision})`;
	const gradesheetSaved = sql`exists (select 1 from ${gradesheetsTable} where ${eq(gradesheetsTable.id, input.id)})`;

	// Every column in the table's order, as an insert from a select takes them.
	// An insert from a select takes no column defaults: a new gradesheet is at its first revision.
	// Test mode is the gradesheet's from here on, whatever the setting is at a later try.
	const row: Record<string, unknown> = {
		revision: 0,
		...input.gradesheet,
		savedAsTest: !input.vatusaLive,
		id: input.id
	};
	const values = sql.join(
		Object.entries(getTableColumns(gradesheetsTable)).map(([key, column]) =>
			row[key] === null || row[key] === undefined ? sql`null` : sql`${sql.param(row[key], column)}`
		),
		sql`, `
	);

	// Under the gradesheet's own guard, and before the request and the draft
	// are written, so each goes in exactly when the gradesheet does.
	const others = resultWrites(
		db,
		{
			enrollmentId: input.enrollment.id,
			changed: input.results,
			shown: input.shown,
			guard: sql`${stillAtRevision}`,
			vatusaLive: input.vatusaLive
		},
		now
	);
	const answers = (await db.batch([
		db
			.insert(gradesheetsTable)
			.select(sql`select ${values} where ${stillAtRevision}`)
			.onConflictDoNothing(),
		...others,
		db
			.update(enrollmentsTable)
			.set({
				lessonPasses: input.enrollment.lessonPasses,
				nextLessonPlanId: input.enrollment.nextLessonPlanId,
				revision: sql`${enrollmentsTable.revision} + 1`,
				updatedAt: now
			})
			.where(and(requestAtRevision, gradesheetSaved)),
		// After the gradesheet is saved, so a refused filing leaves the draft.
		db
			.delete(lessonDraftsTable)
			.where(and(atRevision, gradesheetSaved))
			.returning({ id: lessonDraftsTable.id })
	] as unknown as Parameters<Database['batch']>[0])) as readonly unknown[];
	const deleted = answers[answers.length - 1] as { id: string }[];

	const filed = await db.query.gradesheetsTable.findFirst({
		columns: { teacherCid: true },
		where: eq(gradesheetsTable.id, input.id)
	});
	if (filed?.teacherCid === input.teacherCid) return { filed: true, saved: deleted.length > 0 };
	const draft = await getDraft(db, input.id);
	return { filed: false, stale: draft?.teacherCid === input.teacherCid };
}

/** This teacher's open draft for this request, if they have one. */
export async function findOpenDraft(
	db: Database,
	enrollmentId: string,
	teacherCid: string
): Promise<LessonDraft | null> {
	const draft = await db.query.lessonDraftsTable.findFirst({
		where: and(
			eq(lessonDraftsTable.enrollmentId, enrollmentId),
			eq(lessonDraftsTable.teacherCid, teacherCid)
		)
	});
	return draft ?? null;
}

/** A draft by its id, whoever's it is: the caller decides who may open it. */
export async function getDraft(db: Database, id: string): Promise<LessonDraft | null> {
	const draft = await db.query.lessonDraftsTable.findFirst({
		where: eq(lessonDraftsTable.id, id)
	});
	return draft ?? null;
}

/**
 * Start a lesson: make the teacher's draft for this request from the setup
 * chosen, at revision 0, its timer running from `now`. When they already have
 * one open (a second Start, or two at once), that one is kept and returned
 * instead, unchanged: `started` says which.
 */
export async function startDraft(
	db: Database,
	input: {
		enrollmentId: string;
		teacherCid: string;
		setup: Setup;
		/** The edition's `version.updatedAt` as it was read for the setup. */
		editionUpdatedAt: string;
		/** The plan and scale as they were read for the setup. */
		planAsStarted: PlanAsStarted | null;
	},
	now: Date
): Promise<{ draft: LessonDraft; started: boolean }> {
	const id = crypto.randomUUID();
	const inserted = await db
		.insert(lessonDraftsTable)
		.values({
			id,
			enrollmentId: input.enrollmentId,
			teacherCid: input.teacherCid,
			lessonPlanId: input.setup.planId,
			location: input.setup.location,
			scenarioId: input.setup.scenarioId,
			difficulty: input.setup.difficulty,
			editionUpdatedAt: input.editionUpdatedAt,
			planAsStarted: input.planAsStarted,
			content: { outline: {}, grades: { marks: {}, reasons: {}, comments: {} } },
			startedAt: now,
			revision: 0,
			updatedAt: now
		})
		.onConflictDoNothing({
			target: [lessonDraftsTable.enrollmentId, lessonDraftsTable.teacherCid]
		})
		.returning();
	if (inserted.length > 0) return { draft: inserted[0], started: true };

	const open = await findOpenDraft(db, input.enrollmentId, input.teacherCid);
	if (!open) throw new Error('A lesson draft was neither made nor found');
	return { draft: open, started: false };
}
