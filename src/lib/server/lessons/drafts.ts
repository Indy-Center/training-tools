/**
 * Lesson drafts: a lesson a teacher has started and not yet filed or
 * discarded (`lesson_drafts`). The one place that writes them.
 */
import { and, eq, sql } from 'drizzle-orm';
import type { Database } from '$lib/server/db';
import { lessonDraftsTable, type LessonDraft } from '$lib/db/schema/lessons';
import type { Setup } from '$lib/lesson-setup';
import type { DraftContent, PlanAsStarted } from '$lib/lesson-draft';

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
			content: { outline: {} },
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
