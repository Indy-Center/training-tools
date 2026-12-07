/**
 * "Your training request" on `/`: a student's open request as Centerline
 * `Steps`, with a line for each lesson among the request's own steps
 * (decision 0051). A plain function over what the load read; nothing here
 * reads a clock, a database or a service.
 */
import { FACILITY_ID } from '$lib/config';
import { afterTraining } from '$lib/course-completion';
import { examResultOf, type OtsStatus } from '$lib/ctrs';
import { RESULT_WORDS } from '$lib/lesson-result';
import {
	countingPasses,
	plansOutstanding,
	type FiledLesson,
	type LessonResult
} from '$lib/passing';
import { academyExamFor } from '$lib/vatusa-academy';

export type TimelineState =
	'done' | 'current' | 'upcoming' | 'unmet' | 'skipped' | 'cancelled' | 'note';

/** One step, as Centerline's `Steps` takes it; `date` is a facility day, `YYYY-MM-DD`. */
export type TimelineStep = {
	key: string;
	label: string;
	state: TimelineState;
	said: string | null;
	date: string | null;
	detail: string | null;
	link: { href: string; text: string } | null;
};

/** A lesson plan of the edition the timeline lists, in the course's order. */
export type TimelinePlan = { id: string; code: string; title: string; isExam: boolean };

/** A lesson filed for the request, as passing reads it, with what its line shows. */
export type TimelineLesson = FiledLesson & {
	/** The plan's code and title as the gradesheet filed them. */
	code: string;
	title: string;
	/** Its result as the gradesheet stores it: what its line shows. */
	result: LessonResult;
	/** The lesson's facility day. */
	day: string;
	/** VATUSA's id for its record, once filed there. */
	vatusaRecordId: number | null;
	/**
	 * Voided, and whether it was filed for the wrong student, whose student
	 * has no line for it.
	 */
	voided: { wrongStudent: boolean } | null;
};

/** One of VATUSA's training records for the student, as the line needs it. */
export type TimelineRecord = {
	id: number;
	facility: string;
	/** The session's facility day, and its start. */
	day: string;
	at: Date;
	/** 0 classroom, 1 live, 2 sweatbox. */
	location: 0 | 1 | 2 | null;
	/** VATUSA's `ots_status`: 1 and 2 are rating exams. */
	otsStatus: OtsStatus;
};

export type TimelineInput = {
	course: string;
	status: string;
	/** The facility day the request was made. */
	joinedOn: string;
	/** The written course's days, as the card holds them. */
	vatusaAssignedOn: string | null;
	vatusaCompletedOn: string | null;
	/** The card's Teacher Assigned, the first kept. */
	teacherAssignedOn: string | null;
	/** The card's RE Failed: the latest failed rating exam's day. */
	reFailedOn: string | null;
	/**
	 * The facility day a closed request (Completed, Removed, Withdrawn) reached
	 * that status. `/` shows only open requests and gives none.
	 */
	closedOn?: string | null;
	/** Who examines them, by name, at the rating exam. */
	examiner: string | null;
	/** Whether the request names an examiner (`RE Instructor`): it is or was at its exam. */
	examinerNamed: boolean;
	/** The rating id on the student's active roster row, or null (`heldRating()`). */
	heldRating: number | null;
	/** The edition's lesson plans; null for one Training step. */
	plans: readonly TimelinePlan[] | null;
	/** Every gradesheet filed for the request, voided ones too. */
	lessons: readonly TimelineLesson[];
	/** Plans the request has passed, by id (`lessonPasses`). */
	passed: readonly string[];
	/** Plans credited by the latest placing, by id (`creditedPlanIds`). */
	credited: readonly string[];
	/** The next lesson plan, by id, while one is shown. */
	nextPlanId: string | null;
	/** VATUSA's records for the student; null when VATUSA can't be read. */
	records: readonly TimelineRecord[] | null;
};

const STAGES = ['waitlist', 'in-training', 'rating-exam', 'certification-update'] as const;
type Stage = (typeof STAGES)[number];

const step = (
	key: string,
	label: string,
	state: TimelineState,
	more: Partial<Omit<TimelineStep, 'key' | 'label' | 'state'>> = {}
): TimelineStep => ({
	key,
	label,
	state,
	said: null,
	date: null,
	detail: null,
	link: null,
	...more
});

/**
 * The words of the steps that read differently by state, in one place. Every
 * other step keeps one label in every state.
 */
const WORDS = {
	teacher: {
		upcoming: 'Teacher assignment',
		current: 'Waiting for a teacher assignment',
		done: 'Teacher assigned'
	},
	'vatusa-assigned': {
		current: 'Waiting for the VATUSA Academy course to be assigned',
		done: 'VATUSA Academy course assigned'
	},
	'vatusa-passed': {
		upcoming: 'Pass the VATUSA Academy course',
		current: 'Pass the VATUSA Academy course',
		done: 'VATUSA Academy course passed'
	}
} as const;

/** A step's words for its state; a state with none gets the course's plain name. */
export function stepWords(key: keyof typeof WORDS, state: TimelineState): string {
	const words: Partial<Record<TimelineState, string>> = WORDS[key];
	return words[state] ?? 'VATUSA Academy course';
}

/**
 * The request's steps, first to last: joined; VATUSA's written course where
 * the course has one; Teacher assigned; the lessons (or one Training step);
 * the exam not passed, on the card's RE Failed day when it has one; the
 * Corrective Action Training Plan, being put together at Needs CATP and done
 * once they are recommended again; the rating exam where the course has one
 * and the student doesn't already hold its rating, or the request is or was
 * at the exam; Course complete.
 */
export function ownTimeline(input: TimelineInput): TimelineStep[] {
	// A request that ended early keeps what happened and how it ended; how far it had got isn't kept.
	const ended = input.status === 'removed' || input.status === 'withdrawn';
	const completed = input.status === 'completed';
	// Needs CATP is further training: it sits on the training step. Completed is past every stage.
	const at = completed
		? STAGES.length
		: STAGES.indexOf((input.status === 'needs-catp' ? 'in-training' : input.status) as Stage);
	const stage = (key: Stage): TimelineState => {
		const difference = STAGES.indexOf(key) - at;
		return difference < 0 ? 'done' : difference === 0 ? 'current' : 'upcoming';
	};
	const catp = input.status === 'needs-catp';

	const steps: TimelineStep[] = [
		step('waitlist', 'Joined the waitlist', 'done', { date: input.joinedOn })
	];

	// The written course, from the start so the student sees the order; a date
	// on a course we expect none for still shows.
	const written =
		academyExamFor(input.course) !== null ||
		input.vatusaAssignedOn !== null ||
		input.vatusaCompletedOn !== null;
	const assigned = input.vatusaAssignedOn !== null || input.vatusaCompletedOn !== null;
	const passed = input.vatusaCompletedOn !== null;
	if (written) {
		const assignedState: TimelineState = assigned ? 'done' : 'current';
		const passedState: TimelineState = passed ? 'done' : assigned ? 'current' : 'upcoming';
		steps.push(
			step('vatusa-assigned', stepWords('vatusa-assigned', assignedState), assignedState, {
				date: input.vatusaAssignedOn
			}),
			step('vatusa-passed', stepWords('vatusa-passed', passedState), passedState, {
				date: input.vatusaCompletedOn
			})
		);
	}

	// Waiting, a teacher is what they wait for, once any written course is passed.
	const teacherState: TimelineState = ended
		? input.teacherAssignedOn
			? 'done'
			: 'upcoming'
		: input.status !== 'waitlist'
			? 'done'
			: written && !passed
				? 'upcoming'
				: 'current';
	steps.push(
		step('teacher', stepWords('teacher', teacherState), teacherState, {
			date: input.teacherAssignedOn
		})
	);

	if (input.plans) steps.push(...lessonSteps(input, input.plans));
	else steps.push(step('training', 'Training', catp ? 'done' : stage('in-training')));

	// The exam they didn't pass, on the card's day, whenever it has one: the timeline is their
	// history, so it stays once the exam is later passed. "Not passed" is in the label too; `said`
	// gives a screen reader "(not passed)" where it would hear "(unmet)".
	if (input.reFailedOn) {
		steps.push(
			step('exam-failed', 'Rating exam not passed', 'unmet', {
				date: input.reFailedOn,
				said: 'not passed'
			})
		);
	}
	// The plan is put together while Needs CATP. A failed exam goes there, so once they are
	// recommended again the plan stays, done, between that exam and the next. The card keeps no
	// day for it.
	const recommendedAgain =
		input.reFailedOn !== null && !catp && !ended && input.status !== 'in-training';
	if (catp || recommendedAgain) {
		steps.push(step('catp', 'Corrective Action Training Plan', catp ? 'current' : 'done'));
	}

	// A course with an optional exam shows it only once it is in one. A student who already holds
	// the rating skips the exam, so they see it only if this request is or was at it.
	const atExam = input.status === 'rating-exam' || input.examinerNamed || input.reFailedOn !== null;
	if (afterTraining(input.course, input.heldRating) === 'rating-exam' || atExam) {
		const exam = stage('rating-exam');
		steps.push(
			step('exam', 'Rating exam', exam, {
				detail:
					exam === 'current'
						? input.examiner
							? `Examiner: ${input.examiner}`
							: 'No examiner yet'
						: null
			})
		);
	}

	if (ended) {
		const how = input.status === 'removed' ? 'Removed' : 'Withdrawn';
		return [
			...steps.filter((s) => s.state !== 'current' && s.state !== 'upcoming'),
			step('closed', how, 'cancelled', { said: how.toLowerCase(), date: input.closedOn ?? null })
		];
	}
	if (completed) {
		return [
			// A plan left unpassed is not still to come.
			...steps.filter((s) => s.state !== 'current' && s.state !== 'upcoming'),
			step('complete', 'Course complete', 'done', { date: input.closedOn ?? null })
		];
	}
	steps.push(step('complete', 'Course complete', stage('certification-update')));
	return steps;
}

/**
 * The training part, for a course with lesson plans: a line per lesson by
 * its start, then the next plan, then the plans still to pass. Each lesson
 * shows its stored result, and the plans passed are the request's: nothing
 * is judged again here.
 */
function lessonSteps(input: TimelineInput, plans: readonly TimelinePlan[]): TimelineStep[] {
	const credited = new Set(input.credited);

	const lessons = input.lessons
		// Filed for the wrong student: its student sees neither it nor its line.
		.filter((lesson) => !lesson.voided?.wrongStudent)
		.map((lesson) => {
			const link = { href: `/gradesheets/${lesson.id}`, text: 'Gradesheet' };
			if (lesson.voided) {
				return {
					at: lesson.startedAt,
					step: step(`lesson:${lesson.id}`, `${lesson.code} ${lesson.title}`, 'cancelled', {
						said: 'voided',
						date: lesson.day,
						detail: 'Voided',
						link
					})
				};
			}
			const result = lesson.result;
			const state: TimelineState =
				result === 'passed'
					? 'done'
					: result === 'neutral' || credited.has(lesson.planId)
						? 'note'
						: 'unmet';
			return {
				at: lesson.startedAt,
				step: step(`lesson:${lesson.id}`, `${lesson.code} ${lesson.title}`, state, {
					// Not passed or incomplete, as the result is; a note stands on a pass or a credit.
					said:
						state === 'unmet'
							? RESULT_WORDS[result]
							: state === 'note'
								? RESULT_WORDS.neutral
								: null,
					date: lesson.day,
					link
				})
			};
		});

	// What was taught with no lesson plan: VATUSA's records of ours since the
	// request that no gradesheet filed, exams left out, each linking to its page.
	const filed = new Set(input.lessons.map((lesson) => lesson.vatusaRecordId));
	const records = (input.records ?? [])
		.filter(
			(record) =>
				record.facility === FACILITY_ID &&
				record.day >= input.joinedOn &&
				examResultOf(record.otsStatus) === null &&
				!filed.has(record.id)
		)
		.map((record) => ({
			at: record.at,
			step: step(
				`record:${record.id}`,
				record.location === 1 ? 'Network monitoring' : 'Training record',
				'note',
				{ date: record.day, link: { href: `/records/${record.id}`, text: 'View' } }
			)
		}));

	// By start; lessons before records on the same one, each in the order given.
	const taught = [...lessons, ...records]
		.map((entry, place) => ({ ...entry, place }))
		.sort((a, b) => a.at.getTime() - b.at.getTime() || a.place - b.place)
		.map((entry) => entry.step);

	const label = (plan: TimelinePlan) => `${plan.code} ${plan.title}`;
	const next = plans.find((plan) => plan.id === input.nextPlanId) ?? null;
	const settled = [...countingPasses(plans, input.passed), ...credited];
	const toCome = plansOutstanding(plans, settled).filter((plan) => plan !== next);

	return [
		...plans
			.filter((plan) => !plan.isExam && credited.has(plan.id))
			.map((plan) =>
				step(`plan:${plan.id}`, label(plan), 'skipped', { said: 'credited', detail: 'Credited' })
			),
		...taught,
		...(next ? [step(`plan:${next.id}`, label(next), 'current', { detail: 'Next lesson' })] : []),
		...toCome.map((plan) => step(`plan:${plan.id}`, label(plan), 'upcoming'))
	];
}
