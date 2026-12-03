/**
 * Lesson drafts: a lesson a teacher has started and not yet filed or
 * discarded (`lesson_drafts`). The one place that writes them.
 */
import { and, eq } from 'drizzle-orm';
import type { Database } from '$lib/server/db';
import { lessonDraftsTable, type LessonDraft } from '$lib/db/schema/lessons';
import type { Setup } from '$lib/lesson-setup';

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
