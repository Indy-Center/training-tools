import { index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import type { InferInsertModel, InferSelectModel } from 'drizzle-orm';
import type { GradeMark, Reason } from '$lib/grading';
import { LESSON_LOCATIONS, SCENARIO_DIFFICULTIES } from './lessons';

export type Gradesheet = InferSelectModel<typeof gradesheetsTable>;
export type InsertGradesheet = InferInsertModel<typeof gradesheetsTable>;

/** A lesson's result as its gradesheet keeps it (`LessonResult` in `$lib/passing`). */
export const LESSON_RESULTS = ['passed', 'not-passed', 'neutral'] as const;

/**
 * One graded task of a gradesheet, as the plan had it when filed: the plan
 * task's id, the task's number and name, whether it was required, its mark (a
 * grade's place, number and label, or not observed), and below the minimum
 * its reason. A task left blank is not a line.
 */
export type GradesheetLine = {
	taskId: string;
	number: string;
	name: string;
	required: boolean;
	mark: GradeMark;
	reason: Reason | null;
	comment: string;
};

/** An outline item's title, and those of the items under it. */
export type GradesheetOutlineItem = { title: string; items: GradesheetOutlineItem[] };

/** A point of the scale as the gradesheet copied it. */
export type GradesheetPoint = {
	position: number;
	number: number | null;
	label: string;
	description: string;
};

/**
 * A **gradesheet**: a lesson as its teacher filed it from Finish
 * (`/teach/lesson/[id]/finish`). It copies everything it shows from the
 * edition, so a later edit in the CMS changes none of it.
 *
 * Its id is its draft's: filing the same draft twice makes one. Keyed on ids
 * with no foreign key, like the rest of our training data (0006). Written only
 * by `fileDraft()` in `$lib/server/lessons/drafts.ts`, in the step that
 * deletes the draft; read through `$lib/server/lessons/gradesheets.ts`.
 */
export const gradesheetsTable = sqliteTable(
	'gradesheets',
	{
		id: text('id').primaryKey(),
		/** The student's request (`enrollments.id`), its student and its course. */
		enrollmentId: text('enrollment_id').notNull(),
		cid: text('cid').notNull(),
		course: text('course').notNull(),
		/** The teacher who taught and filed it. */
		teacherCid: text('teacher_cid').notNull(),

		/** The lesson plan, by its id in the edition, with its code and title as filed. */
		lessonPlanId: text('lesson_plan_id').notNull(),
		planCode: text('plan_code').notNull(),
		planTitle: text('plan_title').notNull(),
		/** The request's kept edition: the CMS's id for it, and its number. */
		editionId: text('edition_id').notNull(),
		editionNumber: integer('edition_number'),

		/** The outline's titles. */
		outline: text('outline', { mode: 'json' }).$type<GradesheetOutlineItem[]>().notNull(),
		/** Each graded task, in the plan's order. */
		lines: text('lines', { mode: 'json' }).$type<GradesheetLine[]>().notNull(),
		/** The minimum the lesson was graded against; null when the plan and edition had none. */
		minimum: text('minimum', { mode: 'json' }).$type<GradesheetPoint>(),
		/** The whole scale: its name and points. */
		scaleName: text('scale_name'),
		scale: text('scale', { mode: 'json' }).$type<GradesheetPoint[]>().notNull(),

		/** Where it was taught, and in the sweatbox the scenario's name and difficulty. */
		location: text('location', { enum: LESSON_LOCATIONS }).notNull(),
		scenarioName: text('scenario_name'),
		difficulty: text('difficulty', { enum: SCENARIO_DIFFICULTIES }),
		/** The position worked: facility and type, such as `IND_GND` (courseware 0052). */
		position: text('position').notNull(),
		/** The lesson's start as Finish had it, which orders lessons, and its length in minutes. */
		startedAt: integer('started_at', { mode: 'timestamp_ms' }).notNull(),
		durationMinutes: integer('duration_minutes').notNull(),
		generalComments: text('general_comments').notNull(),

		/** The lesson's result when filed (`$lib/passing`). */
		result: text('result', { enum: LESSON_RESULTS }).notNull(),
		/** The next lesson plan chosen at Finish, with its code and title then; null when none was. */
		nextLessonPlanId: text('next_lesson_plan_id'),
		nextPlanCode: text('next_plan_code'),
		nextPlanTitle: text('next_plan_title'),

		filedAt: integer('filed_at', { mode: 'timestamp_ms' }).notNull()
	},
	(table) => [index('gradesheets_enrollment_idx').on(table.enrollmentId)]
);
