import { sql } from 'drizzle-orm';
import { integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';
import type { InferInsertModel, InferSelectModel } from 'drizzle-orm';
import type { PlanAsStarted, SavedDraftContent } from '$lib/lesson-draft';

export type LessonDraft = InferSelectModel<typeof lessonDraftsTable>;
export type InsertLessonDraft = InferInsertModel<typeof lessonDraftsTable>;

/** Where a lesson is taught: the CMS's names for a lesson plan's locations. */
export const LESSON_LOCATIONS = ['classroom', 'live', 'sweatbox'] as const;
export type LessonLocationCode = (typeof LESSON_LOCATIONS)[number];

/** A sweatbox scenario's difficulties, easiest first, as the CMS names its events'. */
export const SCENARIO_DIFFICULTIES = ['easy', 'medium', 'hard'] as const;
export type ScenarioDifficulty = (typeof SCENARIO_DIFFICULTIES)[number];

/**
 * A lesson a teacher has started and not yet filed or discarded: the
 * **draft**, made by Start on `/teach/lesson/new` and taught from
 * `/teach/lesson/[id]`. Every row is open: filing or discarding a lesson
 * deletes its draft, and so does the enrolment closing for good.
 *
 * One per teacher and enrolment, held by the unique index; two teachers may
 * each have one for the same student. Opened only by `teacherCid`.
 *
 * Keyed on ids with no foreign key, like the rest of our training data (0006).
 * Read and written through `$lib/server/lessons/drafts.ts`.
 */
export const lessonDraftsTable = sqliteTable(
	'lesson_drafts',
	{
		id: text('id').primaryKey(),
		/** The student's request (`enrollments.id`). */
		enrollmentId: text('enrollment_id').notNull(),
		/** The teacher who started it, and the only one who may open it. */
		teacherCid: text('teacher_cid').notNull(),
		/**
		 * The lesson plan taught, by its id in the request's kept edition
		 * (`enrollments.edition_id`), which the plan is always read from.
		 */
		lessonPlanId: text('lesson_plan_id').notNull(),
		/** Where it is taught: one of the plan's locations, or any of the three when it names none. */
		location: text('location', { enum: LESSON_LOCATIONS }).notNull(),
		/** The sweatbox scenario chosen, by its id in the plan; null anywhere else, or when the plan has none. */
		scenarioId: text('scenario_id'),
		/** The scenario's difficulty; null without a scenario, or when its events have none. */
		difficulty: text('difficulty', { enum: SCENARIO_DIFFICULTIES }),
		/**
		 * The edition's `version.updatedAt` when the lesson was started, so the
		 * draft can say what an edit to the edition changed since.
		 */
		editionUpdatedAt: text('edition_updated_at').notNull(),
		/** When Start was pressed: the lesson's timer runs from here. */
		startedAt: integer('started_at', { mode: 'timestamp_ms' }).notNull(),
		/**
		 * Counts the saves. Each save names the revision it was made from and is
		 * refused when that is no longer the latest, so a second tab can't
		 * overwrite the first.
		 */
		revision: integer('revision').notNull().default(0),
		/**
		 * What the teacher has done in the lesson so far, saved as it changes
		 * (`$lib/lesson-draft`'s `DraftContent`): the outline's ticks and the
		 * tasks' grades. One saved before grading has no grades: read it with
		 * `parseDraftContent`.
		 */
		content: text('content', { mode: 'json' })
			.$type<SavedDraftContent>()
			.notNull()
			.default({ outline: {} }),
		/**
		 * The lesson plan (without its body) and the edition's scale as they were
		 * at Start, so the draft can say what an edit to the edition changed, and
		 * still show the plan if the edition can't be read. Null on drafts started
		 * before it was kept.
		 */
		planAsStarted: text('plan_as_started', { mode: 'json' }).$type<PlanAsStarted>(),
		/**
		 * The same copy, as the edition last had it whenever the lesson was
		 * opened: what a draft is shown and graded on once its plan leaves the
		 * edition, and where a task added after Start and since taken out is
		 * named. Null until the lesson is opened, and then it is read from
		 * `planAsStarted`.
		 */
		planLastSeen: text('plan_last_seen', { mode: 'json' }).$type<PlanAsStarted>(),
		updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull()
	},
	(table) => [
		uniqueIndex('lesson_drafts_enrollment_teacher_unique').on(table.enrollmentId, table.teacherCid)
	]
);
