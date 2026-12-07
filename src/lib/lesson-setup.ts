/**
 * Setting up a lesson (`/teach/lesson/new`): which lesson plans are offered,
 * which is the student's next, what the form says about the one chosen, and
 * where, which scenario and how hard. Plain functions over the edition, for
 * the page and the Start action alike.
 */
import type { CourseEdition, LessonPlan, Scenario } from '$lib/server/cms/courseware-schema';
import type { Enrollment, EnrollmentStatus } from '$lib/db/schema/enrollments';
import { isGradesheetStudent } from '$lib/gradesheet-student';
import { mayOpenRequest } from '$lib/teachers';
import {
	SCENARIO_DIFFICULTIES,
	type LessonLocationCode,
	type ScenarioDifficulty
} from '$lib/db/schema/lessons';

/** Shown instead of setup's form, and refusing Start, while the student's edition can't be read. */
export const LESSONS_UNREADABLE = "Lessons can't be started right now: the course can't be read.";

/**
 * Where setup's form posts Start: the named action, keeping `?student=`, which
 * says whose lesson it is (a bare `?/start` would drop it).
 */
export function startAction(student: string): string {
	return `?${new URLSearchParams({ student })}&/start`;
}

/** The statuses a lesson is taught at. */
export const LESSON_STATUSES = ['in-training', 'rating-exam'] as const satisfies EnrollmentStatus[];

/**
 * Whether this teacher may start (or open) a lesson for this request's
 * student: they may open the request (`mayOpenRequest`: on the roster and
 * active, may teach the course, never their own), it is at In Training or
 * Rating Exam, and its student is a gradesheet student whose gradesheets have
 * not ended.
 */
export function mayTeachLesson(
	request: Parameters<typeof mayOpenRequest>[0] &
		Pick<Enrollment, 'editionId' | 'gradesheetsEndedOn'>,
	teacher: Parameters<typeof mayOpenRequest>[1],
	levels: Parameters<typeof mayOpenRequest>[2]
): boolean {
	if (!(LESSON_STATUSES as readonly string[]).includes(request.status)) return false;
	if (!isGradesheetStudent(request) || request.gradesheetsEndedOn !== null) return false;
	return mayOpenRequest(request, teacher, levels);
}

/** A sweatbox scenario as setup offers it. */
export type SetupScenario = {
	id: string;
	name: string;
	description: string;
	/** Its events' difficulties, easiest first; empty when it has no events. */
	difficulties: ScenarioDifficulty[];
};

/** A lesson plan as setup offers it. */
export type SetupPlan = {
	id: string;
	code: string;
	title: string;
	/** Planned minutes, if the plan says. */
	time: number | null;
	isExam: boolean;
	/** As the CMS has them; `[]` means all three. */
	locations: LessonLocationCode[];
	/** The minimum grade, as shown: the plan's own or the edition's default. Null with neither. */
	minimum: string | null;
	/** Its scenarios, retired ones left out. */
	scenarios: SetupScenario[];
};

/** The order setup offers places in, and their labels. */
export const LOCATION_LABELS: Record<LessonLocationCode, string> = {
	sweatbox: 'Sweatbox',
	live: 'Live network',
	classroom: 'Classroom'
};
const LOCATION_ORDER = Object.keys(LOCATION_LABELS) as LessonLocationCode[];

/** Every lesson plan of an edition in the course's order, exams included, as setup offers them. */
export function setupPlans(edition: CourseEdition): SetupPlan[] {
	return edition.modules.flatMap((module) =>
		module.lessonPlans.map((plan) => setupPlan(plan, edition))
	);
}

function setupPlan(plan: LessonPlan, edition: CourseEdition): SetupPlan {
	const minimum = plan.minimum ?? edition.defaultMinimum;
	return {
		id: plan.id,
		code: plan.code,
		title: plan.title,
		time: plan.time,
		isExam: plan.isExam,
		locations: plan.locations,
		minimum: minimum ? String(minimum.number ?? minimum.label) : null,
		scenarios: plan.scenarios
			.filter((scenario) => !scenario.retired)
			.map((scenario) => ({
				id: scenario.id,
				name: scenario.name,
				description: scenario.description,
				difficulties: difficultiesOfEvents(scenario)
			}))
	};
}

function difficultiesOfEvents(scenario: Scenario): ScenarioDifficulty[] {
	return SCENARIO_DIFFICULTIES.filter((level) =>
		scenario.events.some((event) => event.difficulty === level)
	);
}

/**
 * The student's next lesson plan: the first that is not an exam and not
 * passed or credited (`settled`, by plan id), until something sets a next.
 * Null when every one is.
 */
export function nextLessonPlan<P extends Pick<SetupPlan, 'id' | 'isExam'>>(
	plans: readonly P[],
	settled: ReadonlySet<string>
): P | null {
	return plans.find((plan) => !plan.isExam && !settled.has(plan.id)) ?? null;
}

/**
 * What the form says about the plan chosen, or null: a repeat (with its
 * outstanding items), practice at Rating Exam, or a plan ahead of or earlier
 * than their next. `repeat` is the plan's earlier lessons' outcome, null when
 * it has none.
 */
export function setupNote(
	plan: Pick<SetupPlan, 'id'>,
	at: {
		next: Pick<SetupPlan, 'id' | 'code'> | null;
		status: EnrollmentStatus;
		repeat: { outstanding: number } | null;
	},
	/** The edition's plans in the course's order. */
	plans: readonly Pick<SetupPlan, 'id'>[]
): string | null {
	if (at.repeat) {
		const n = at.repeat.outstanding;
		return n === 0
			? 'Repeat: already passed.'
			: `Repeat: ${n} outstanding ${n === 1 ? 'item' : 'items'}.`;
	}
	if (at.status === 'rating-exam') return 'Practice: they are waiting for a rating exam.';
	const next = at.next;
	if (!next || plan.id === next.id) return null;
	const place = (id: string) => plans.findIndex((p) => p.id === id);
	const ahead = place(plan.id) > place(next.id);
	return `${ahead ? 'Ahead of' : 'Earlier than'} their next lesson, ${next.code}.`;
}

/** Where a plan may be taught, in the order setup offers them: its own, or all three. */
export function locationsOf(plan: Pick<SetupPlan, 'locations'>): LessonLocationCode[] {
	return LOCATION_ORDER.filter(
		(location) => plan.locations.length === 0 || plan.locations.includes(location)
	);
}

/** What Start makes a draft of. */
export type Setup = {
	planId: string;
	location: LessonLocationCode;
	scenarioId: string | null;
	difficulty: ScenarioDifficulty | null;
};

export type SetupProblems = Partial<
	Record<'plan' | 'location' | 'scenario' | 'difficulty', string>
>;

/**
 * The setup form, checked against the edition's plans: a plan that is not an
 * exam; where, from the plan's places (taken without asking when it has one);
 * in the sweatbox, one of its scenarios when it has any, and a difficulty
 * when the scenario's events have more than one (the one, or none, otherwise).
 */
export function checkSetup(
	form: FormData,
	plans: readonly SetupPlan[]
): { ok: true; setup: Setup } | { ok: false; problems: SetupProblems } {
	const field = (name: string) => {
		const value = form.get(name);
		return typeof value === 'string' && value !== '' ? value : null;
	};

	const plan = plans.find((p) => p.id === field('plan') && !p.isExam);
	if (!plan) return { ok: false, problems: { plan: 'Choose a lesson.' } };

	const places = locationsOf(plan);
	const sent = field('location');
	const location =
		sent === null && places.length === 1 ? places[0] : places.find((place) => place === sent);
	if (!location) return { ok: false, problems: { location: 'Choose where.' } };

	if (location !== 'sweatbox' || plan.scenarios.length === 0) {
		return { ok: true, setup: { planId: plan.id, location, scenarioId: null, difficulty: null } };
	}

	const scenario = plan.scenarios.find((s) => s.id === field('scenario'));
	if (!scenario) return { ok: false, problems: { scenario: 'Choose a scenario.' } };

	const levels = scenario.difficulties;
	const difficulty =
		levels.length <= 1 ? (levels[0] ?? null) : levels.find((l) => l === field('difficulty'));
	if (difficulty === undefined) {
		return { ok: false, problems: { difficulty: 'Choose a difficulty.' } };
	}

	return { ok: true, setup: { planId: plan.id, location, scenarioId: scenario.id, difficulty } };
}
