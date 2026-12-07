import type { RosterMemberRow } from '$lib/db/schema/roster';
import type { Enrollment } from '$lib/db/schema/enrollments';
import type { Consolidation } from '$lib/consolidation';
import type { CourseCode } from '$lib/courses';
import { resolvePlacement } from '$lib/course-placement';
import { isInRestoreWindow } from '$lib/roster-removal';
import { getRosterMember } from '$lib/server/roster';
import { getOwnStanding } from '$lib/server/enrollments/own-standing';
import { getConsolidation } from '$lib/server/consolidation';
import { requireSession } from '$lib/server/guards';
import { resolveTrainingFlow, type TrainingFlow } from '$lib/training-flow';
import { atcRating, atcRatingId, isVatusaMember } from '$lib/user';

export type TrainingContext = {
	flow: TrainingFlow;
	rosterMember: RosterMemberRow | null;
	/** The request open to them (`ownStanding()`): never one at Audit. */
	openEnrollment: Enrollment | null;
	/**
	 * Credential codes held unrevoked: the only ones shown to them. Empty for
	 * anyone not on the roster.
	 */
	held: string[];
	/**
	 * What counts as held for the next course, Tier 2 and whether training is
	 * finished: `held` and the course at Audit (`ownStanding()`).
	 */
	heldForNext: string[];
	/**
	 * The course just finished, at Audit, for the line of congratulations above
	 * the next course's view; null with a request open, or off the roster.
	 */
	finished: string | null;
	/** Only looked up when it decides the branch; null otherwise. */
	consolidation: Consolidation | null;
	/**
	 * The next course in their progression, and what consolidation is holding
	 * back. Null at the top of the ladder.
	 */
	nextCourse: CourseCode | null;
	/**
	 * Every course the enroll view offers and the enroll action accepts, the
	 * one it selects first: usually `nextCourse` alone. See `resolvePlacement()`.
	 */
	courseOptions: CourseCode[];
	/** Their rating as the facility records it, else as VATSIM told identity. */
	ratingShort: string | null;
};

/**
 * Gather what `resolveTrainingFlow()` needs for the signed-in member, and resolve.
 *
 * The one place `/` (its load and its enroll action) and `/enroll/tier-2` get
 * their answer from, so the eligibility rules live in the pure functions and
 * nowhere else — a page and the action behind it cannot work the next course
 * out differently.
 *
 * The open request is looked up for everyone, not just home controllers: a
 * request outlives a roster change, and its owner still needs to see it and be
 * able to withdraw it.
 *
 * VATSIM is only called when the answer hinges on it. Resolving once without a
 * consolidation fails closed to `consolidating` in exactly that case — a home
 * controller with no open request and a course left to take — so the second
 * pass reuses the ordering rather than restating it here.
 */
export async function loadTrainingContext(locals: App.Locals): Promise<TrainingContext> {
	const session = requireSession(locals);
	const cid = session.user.cid;
	const rosterMember = await getRosterMember(locals.db, cid);
	const membership = rosterMember?.membership ?? null;

	// The one place that decides their open request and what counts as held: at
	// Audit the request is closed to them, and its course counts as held for
	// what comes next (decisions/0050).
	const standing = await getOwnStanding(locals);
	const openEnrollment = standing.open;
	// Credentials count only for someone on the roster.
	const held = membership ? standing.held : [];
	const heldForNext = membership ? standing.heldForNext : [];

	// Prefer VATUSA's rating for rostered members (it is the facility's own
	// record); fall back to what identity captured from VATSIM Connect.
	const ratingShort = rosterMember?.ratingShort ?? atcRating(session.user) ?? null;

	const input = {
		membership,
		ratingId: rosterMember?.rating ?? atcRatingId(session.user),
		ratingShort,
		inVatusa: isVatusaMember(session.user),
		openStatus: openEnrollment?.status ?? null,
		inRestoreWindow: openEnrollment ? isInRestoreWindow(openEnrollment) : false,
		held: heldForNext
	};

	const { suggested: nextCourse, options: courseOptions } = resolvePlacement({
		held: heldForNext
	});

	let flow = resolveTrainingFlow(input);
	let consolidation: Consolidation | null = null;

	if (flow === 'consolidating') {
		consolidation = await getConsolidation(cid, nextCourse);
		flow = resolveTrainingFlow({ ...input, consolidation });
	}

	return {
		flow,
		rosterMember,
		openEnrollment,
		held,
		heldForNext,
		finished: membership ? (standing.finished?.course ?? null) : null,
		consolidation,
		nextCourse,
		courseOptions,
		ratingShort
	};
}
