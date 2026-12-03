/**
 * **Placing**: starting a student at a later lesson plan of their edition,
 * with the earlier ones credited as passed (`creditedBefore()` in
 * `$lib/passing`). Pure: who may be placed, on what, and what each refusal
 * says. Staff place, with a reason; the save is
 * `$lib/server/enrollments/placing.ts`, offered through `staffOffers()`.
 */
import type { CourseEdition } from '$lib/server/cms/courseware-schema';
import type { Enrollment } from '$lib/db/schema/enrollments';
import { courseName } from '$lib/courses';

/** A student whose gradesheets ended at Needs CATP: never placed. */
export const GRADESHEETS_ENDED = 'They finish on training reports after Needs CATP.';

/** Any other stage Place isn't for: Rating Exam, Needs CATP. */
export const PLACE_WRONG_STAGE =
	'Place at a lesson plan is for a student on the waitlist or in training.';

/** A placing made from a revision of the request that has moved on since. */
export const PLACE_STALE = 'This request was changed since you opened it. Reload to see it.';

/** A placing with no reason. */
export const SAY_WHY = 'Say why.';

/** Why no one on the course can be placed: no edition fit to place on. */
export function noEditionToPlace(course: string): string {
	return `${courseName(course)} has no published edition with a number on every grade point, so no one can be placed yet.`;
}

type PlaceRequest = Pick<Enrollment, 'status' | 'gradesheetsEndedOn'>;

/**
 * Whether the request's stage allows placing: on the waitlist or In Training,
 * while gradesheets haven't ended. Open and not at Audit is the caller's
 * (`staffOffers()`).
 */
export function mayBePlaced(request: PlaceRequest): boolean {
	return (
		(request.status === 'waitlist' || request.status === 'in-training') &&
		request.gradesheetsEndedOn === null
	);
}

/** Why the request's stage refuses placing: its gradesheets ended, or it isn't a stage for it. */
export function placeStageRefusal(request: PlaceRequest): string {
	return request.gradesheetsEndedOn !== null ? GRADESHEETS_ENDED : PLACE_WRONG_STAGE;
}

/**
 * Whether a student may be placed on this edition: there is one, and every
 * point of its scale has a number. An edition with no scale passes, as it
 * does for the gradesheets switch.
 */
export function isPlaceable(edition: Pick<CourseEdition, 'scale'> | null): boolean {
	if (!edition) return false;
	return !edition.scale?.points.some((point) => point.number === null);
}
