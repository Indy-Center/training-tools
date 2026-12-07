import { index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import type { InferInsertModel, InferSelectModel } from 'drizzle-orm';
import type { GradeMark, Reason } from '$lib/grading';
import { LESSON_LOCATIONS, SCENARIO_DIFFICULTIES } from './lessons';

/** Where a course goes when its training ends (`AfterTraining` in `$lib/course-completion`). */
const AFTER_TRAINING = ['rating-exam', 'certification-update'] as const;

export type Gradesheet = InferSelectModel<typeof gradesheetsTable>;
export type InsertGradesheet = InferInsertModel<typeof gradesheetsTable>;

/** A lesson's result as its gradesheet keeps it (`LessonResult` in `$lib/passing`). */
export const LESSON_RESULTS = ['passed', 'not-passed', 'incomplete', 'neutral'] as const;

/**
 * One graded task of a gradesheet, as the plan had it when filed: the plan
 * task's id, the task's number and name, whether it was required, its mark (a
 * grade's place, number and label, or not observed), and below the minimum
 * its reason. A task left blank is not one of these.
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

/**
 * A required task a repeat left blank because an earlier lesson met it, kept
 * as a hidden line: no mark, and `metBy`, the gradesheet that met it when
 * this one was filed. It is there so the lesson is judged again when that
 * earlier gradesheet is corrected or voided (`standing()` in `$lib/passing`),
 * and for nothing else: it is not shown on the gradesheet, not sent in
 * VATUSA's notes, and not counted in an average or a reason. Once a filing, a
 * correction or a void leaves its task met nowhere, it becomes a not observed
 * line (`linesShowingUnmet()`), and stays one.
 */
export type MetEarlierLine = {
	taskId: string;
	number: string;
	name: string;
	required: true;
	mark: null;
	metBy: string;
};

/** A line as a gradesheet stores it: a graded task, or a hidden one met earlier. */
export type StoredLine = GradesheetLine | MetEarlierLine;

/** The lines a gradesheet shows, sends and counts: its graded tasks, the hidden ones left out. */
export function shownLines(lines: readonly StoredLine[]): GradesheetLine[] {
	return lines.filter((line): line is GradesheetLine => line.mark !== null);
}

/** A gradesheet's hidden lines: the required tasks it left to an earlier lesson. */
export function hiddenLines(lines: readonly StoredLine[]): MetEarlierLine[] {
	return lines.filter((line): line is MetEarlierLine => line.mark === null);
}

/** A hidden line whose task is met nowhere any more, as the not observed line it becomes. */
export function notObservedLine(line: MetEarlierLine): GradesheetLine {
	const { taskId, number, name } = line;
	return { taskId, number, name, required: true, mark: 'not-observed', reason: null, comment: '' };
}

/**
 * A gradesheet's lines once the tasks in `unmet` are met nowhere (`Standing`'s
 * `unmet` in `$lib/passing`): each hidden line among them becomes a not
 * observed line in its place, shown, sent and counted like any other. Null
 * when no hidden line is among them, so nothing changes.
 */
export function linesShowingUnmet(
	lines: readonly StoredLine[],
	unmet: readonly string[]
): StoredLine[] | null {
	const shows = (line: StoredLine): line is MetEarlierLine =>
		line.mark === null && unmet.includes(line.taskId);
	if (!lines.some(shows)) return null;
	return lines.map((line) => (shows(line) ? notObservedLine(line) : line));
}

/** An outline item's title, and those of the items under it. */
export type GradesheetOutlineItem = { title: string; items: GradesheetOutlineItem[] };

/** A point of the scale as the gradesheet copied it. */
export type GradesheetPoint = {
	position: number;
	number: number | null;
	label: string;
	description: string;
};

/** A value of its record that VATUSA still shows after an update it couldn't take. */
export type VatusaStill =
	| { field: 'location'; shows: 'classroom' | 'live' | 'sweatbox' }
	| { field: 'score'; shows: number };

/**
 * A **gradesheet**: a lesson as its teacher filed it from Finish
 * (`/teach/lesson/[id]/finish`). It copies everything it shows from the
 * edition, so a later edit in the CMS changes none of it.
 *
 * Its id is its draft's: filing the same draft twice makes one. Keyed on ids
 * with no foreign key, like the rest of our training data (0006). Written only
 * by `fileDraft()` in `$lib/server/lessons/drafts.ts`, in the step that
 * deletes the draft; read through `$lib/server/lessons/gradesheets.ts`. Afterwards
 * only its `vatusa…` and `card…` columns change, and a correction
 * (`$lib/server/lessons/corrections.ts`) rewrites what the teacher filled in.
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
		/** Each graded task, in the plan's order, and among them a repeat's hidden lines. */
		lines: text('lines', { mode: 'json' }).$type<StoredLine[]>().notNull(),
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

		/**
		 * The lesson's result (`$lib/passing`): the one source of it, written
		 * when filed and kept right by every filing, correction and void on its
		 * request that changes it (`$lib/server/lessons/rejudging.ts`).
		 */
		result: text('result', { enum: LESSON_RESULTS }).notNull(),
		/** The next lesson plan chosen at Finish, with its code and title then; null when none was. */
		nextLessonPlanId: text('next_lesson_plan_id'),
		nextPlanCode: text('next_plan_code'),
		nextPlanTitle: text('next_plan_title'),

		filedAt: integer('filed_at', { mode: 'timestamp_ms' }).notNull(),
		/**
		 * Whether it was saved in test mode (`CTRS_SUBMIT`), decided once, when it
		 * is saved: a test is only ever checked by VATUSA and never moves a card,
		 * even once the app is live, and one saved live is never turned into a test.
		 */
		savedAsTest: integer('saved_as_test', { mode: 'boolean' }).notNull().default(false),

		/**
		 * Where it stands with VATUSA, written only by
		 * `$lib/server/lessons/vatusa-filing.ts`. On VATUSA once it has a record
		 * id; a test once `vatusaTestAt` is set, and then never sent; otherwise
		 * not there yet, and the 10-minute job tries again.
		 */
		/** VATUSA's id for its training record. */
		vatusaRecordId: integer('vatusa_record_id'),
		/** When VATUSA checked it in test mode (`CTRS_SUBMIT`), filing nothing. */
		vatusaTestAt: integer('vatusa_test_at', { mode: 'timestamp_ms' }),
		/** When sending it was first tried, and when the latest try began. */
		vatusaFirstTriedAt: integer('vatusa_first_tried_at', { mode: 'timestamp_ms' }),
		vatusaLastTriedAt: integer('vatusa_last_tried_at', { mode: 'timestamp_ms' }),
		/** Why the latest try didn't file it, in VATUSA's words where it gave any; null once it has. */
		vatusaMessage: text('vatusa_message'),
		/** When the training admins were alerted that it isn't on VATUSA: once per gradesheet. */
		vatusaAlertedAt: integer('vatusa_alerted_at', { mode: 'timestamp_ms' }),

		/**
		 * How its teacher ended the course at Finish: recommended for the rating
		 * exam, or training complete (to Audit). Null for a lesson that didn't.
		 * A recommendation is filed with `ots_status` 3.
		 */
		endsCourse: text('ends_course', { enum: AFTER_TRAINING }),
		/**
		 * The card's move for a course it ended, written only by
		 * `$lib/server/lessons/card-moves.ts`. Owed while `endsCourse` is set and
		 * neither of the first two is: done once Jira took the move or the card
		 * was read as no longer In Training (`cardMovedAt`), never made in test
		 * mode (`cardTestAt`).
		 */
		cardMovedAt: integer('card_moved_at', { mode: 'timestamp_ms' }),
		cardTestAt: integer('card_test_at', { mode: 'timestamp_ms' }),
		/** When a correction or void took away the pass the move waited on: it is dropped, never retried. */
		cardStoppedAt: integer('card_stopped_at', { mode: 'timestamp_ms' }),
		/** When Jira first refused the move, and why the latest try didn't make it, in Jira's words. */
		cardRefusedAt: integer('card_refused_at', { mode: 'timestamp_ms' }),
		cardMessage: text('card_message'),
		/** When the training admins were alerted that Jira has refused the move for an hour: once per gradesheet. */
		cardAlertedAt: integer('card_alerted_at', { mode: 'timestamp_ms' }),

		/**
		 * Corrections, written only by `$lib/server/lessons/corrections.ts`.
		 * `revision` counts them: a correction made from an older one is refused.
		 * Who made the latest, and when, is kept for staff; earlier wording isn't.
		 */
		revision: integer('revision').notNull().default(0),
		correctedByCid: text('corrected_by_cid'),
		correctedAt: integer('corrected_at', { mode: 'timestamp_ms' }),
		/**
		 * Where a correction stands with VATUSA, written by `corrections.ts`,
		 * `rejudging.ts` and `./vatusa-update.ts`. The record on VATUSA is behind
		 * while `vatusaUpdateSince` is set (when a correction made it so, or
		 * another lesson's filing, correction or void changed its result): the 10-minute
		 * job sends it again, and the training admins are alerted once
		 * (`vatusaUpdateAlertedAt`) when it has been behind an hour. Why the latest
		 * try failed is `vatusaMessage`.
		 */
		vatusaUpdateSince: integer('vatusa_update_since', { mode: 'timestamp_ms' }),
		vatusaUpdateAlertedAt: integer('vatusa_update_alerted_at', { mode: 'timestamp_ms' }),
		/** When the training admins were told VATUSA no longer holds its record; it is not filed again. */
		vatusaMissingAt: integer('vatusa_missing_at', { mode: 'timestamp_ms' }),
		/** What VATUSA can't take and so still shows, from the latest update. */
		vatusaStill: text('vatusa_still', { mode: 'json' }).$type<VatusaStill[]>(),

		/**
		 * Voiding, written only by `$lib/server/lessons/voiding.ts`. A voided
		 * gradesheet stays, counting towards nothing. Who voided it, when, what
		 * was wrong (`voidWrongStudent`: filed for the wrong student, whose
		 * student then sees none of it) and why are for staff.
		 */
		voidedAt: integer('voided_at', { mode: 'timestamp_ms' }),
		voidedByCid: text('voided_by_cid'),
		voidWrongStudent: integer('void_wrong_student', { mode: 'boolean' }),
		voidReason: text('void_reason'),
		/**
		 * Its record on VATUSA is owed a delete from the void until this is set,
		 * written by `./vatusa-delete.ts`: when VATUSA was seen to hold none
		 * (deleted, already gone, or never filed). `vatusaDeleteAlertedAt` is when
		 * the training admins were told it still wasn't, an hour after the void.
		 */
		vatusaGoneAt: integer('vatusa_gone_at', { mode: 'timestamp_ms' }),
		vatusaDeleteAlertedAt: integer('vatusa_delete_alerted_at', { mode: 'timestamp_ms' })
	},
	(table) => [index('gradesheets_enrollment_idx').on(table.enrollmentId)]
);
