/**
 * Which of staff's actions a request's stage allows, and why one is refused:
 * the rule behind `staffActions` in `$lib/server/enrollments/student-actions`,
 * which re-exports it. Pure, so a row's offers and the action that carries one
 * out ask the same thing. What a step needs beyond its stage (a VATUSA course,
 * a teacher who may teach) is the step's own check.
 *
 * At Audit every one refuses (decisions/0050): the request only moves to
 * Completed, from the audit queue.
 */
import type { Enrollment } from '$lib/db/schema/enrollments';
import { mayEditAvailability } from '$lib/enrollment';
import { isGradesheetStudent } from '$lib/gradesheet-student';
import { isAtAudit } from '$lib/own-standing';
import { mayBePlaced, placeStageRefusal } from '$lib/placing';
import { SHEET_STATUSES } from '$lib/waitlist';

export const STAFF_ACTIONS = [
	'assignVatusa',
	'completeVatusa',
	'assignTeacher',
	'changeTeacher',
	'changeNextLesson',
	'changeCourse',
	'removeStudent',
	'withdrawStudent',
	'editAvailability',
	'keepInLine',
	'stopKeepingInLine',
	'place',
	'allowExaminer',
	'discardLesson'
] as const;
export type StaffAction = (typeof STAFF_ACTIONS)[number];

/** Each of staff's actions, and whether the request's stage allows it. */
export type StaffOffers = Record<StaffAction, boolean>;

/** What the rule reads of a request. */
export type StaffRequest = Pick<
	Enrollment,
	'status' | 'withdrawnAt' | 'editionId' | 'gradesheetsEndedOn'
>;

/** Every refusal at Audit, here and in Edit card. */
export const AT_AUDIT = 'This request is at Audit, so it can only be completed.';

const GONE = 'That request is no longer open. Reload the page.';

/**
 * The refusal of an action at a sheet stage it isn't for. The first two are
 * today's wording, from `assignTeacher()` and `changeTeacher()`.
 */
const WRONG_STAGE: Partial<Record<StaffAction, string | ((request: StaffRequest) => string)>> = {
	assignTeacher: 'That request is no longer on the waitlist.',
	changeTeacher: 'They have no teacher yet. Assign one instead.',
	changeNextLesson: 'Change next lesson is for a student in training with gradesheets.',
	changeCourse: 'Only a student on the waitlist can change course.',
	place: placeStageRefusal,
	allowExaminer: 'Allow an examiner is for a request at Rating Exam.'
};

/** Open and on the sheet: not withdrawn, and at one of its stages. */
function onSheet(request: StaffRequest): boolean {
	return (
		request.withdrawnAt === null && (SHEET_STATUSES as readonly string[]).includes(request.status)
	);
}

/**
 * The actions a request's stage allows staff. None at Audit, or once closed.
 * A teacher is assigned on the waitlist and changed after it; the next lesson
 * is changed for a gradesheet student in training, while their gradesheets
 * last; the course is changed on the waitlist alone; availability while
 * `mayEditAvailability()`; placing on the waitlist or In Training while
 * gradesheets haven't ended (`mayBePlaced()`), with the switch on or off.
 */
export function staffOffers(request: StaffRequest): StaffOffers {
	const open = onSheet(request);
	const waiting = request.status === 'waitlist';
	return {
		assignVatusa: open,
		completeVatusa: open,
		assignTeacher: open && waiting,
		changeTeacher: open && !waiting,
		changeNextLesson:
			open &&
			request.status === 'in-training' &&
			isGradesheetStudent(request) &&
			request.gradesheetsEndedOn === null,
		changeCourse: open && waiting,
		removeStudent: open,
		withdrawStudent: open,
		editAvailability: open && mayEditAvailability(request),
		keepInLine: open,
		stopKeepingInLine: open,
		place: open && mayBePlaced(request),
		// Who may (a training admin) is the action's check.
		allowExaminer: open && request.status === 'rating-exam',
		// Who may (a training admin) is the action's check; a lesson open at any open stage.
		discardLesson: open
	};
}

/** Why staff may not take this action on this request, or null when its stage allows it. */
export function staffRefusal(
	action: StaffAction,
	request: StaffRequest | null
): { status: 404 | 409; message: string } | null {
	if (request && isAtAudit(request)) return { status: 409, message: AT_AUDIT };
	if (!request || !onSheet(request)) return { status: 404, message: GONE };
	// Availability's stages are refused by saving it (`saveAvailability()`), as today.
	const wrong = WRONG_STAGE[action];
	if (staffOffers(request)[action] || !wrong) return null;
	return { status: 409, message: typeof wrong === 'string' ? wrong : wrong(request) };
}
