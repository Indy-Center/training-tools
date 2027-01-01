/**
 * Placing a student at a lesson plan of their edition, and saving it
 * (`$lib/placing` holds the rule; `staffActions.place` in `student-actions.ts`
 * the action). Staff only, with a reason, on the waitlist or In Training,
 * with the switch on or off.
 *
 * - The edition is the request's kept one, or, with none, the course's current
 *   one, which the save keeps. Either must have a number on every grade point.
 * - Every lesson plan before the one placed at that is not an exam is
 *   credited, and the plan becomes next. Placing again replaces the credits
 *   with the latest's, either way; passes (`lessonPasses`) are never touched.
 * - One write, guarded on the request's revision: a placing made from an older
 *   revision is refused and nothing of it is written. Each placing moves the
 *   revision on by one.
 * - Then a note on the card, without the reason. The card is noted only: a
 *   placing stands though Jira can't be reached.
 */
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { Database } from '$lib/server/db';
import { enrollmentsTable, type Enrollment } from '$lib/db/schema/enrollments';
import { CMS_UNREADABLE } from '$lib/gradesheets-switch';
import { creditedBefore, mayBeNext } from '$lib/passing';
import { PLACE_STALE, SAY_WHY, isPlaceable, noEditionToPlace } from '$lib/placing';
import { CmsError } from '$lib/server/cms';
import { getCurrentEdition, type CourseEdition } from '$lib/server/cms/courseware';
import { logRequestEvent } from '$lib/server/activity';
import { resolveJiraConfig } from '$lib/server/jira/client';
import { note } from './completion';
import { getKeptEdition } from './edition';

/** A lesson plan to place at that isn't one of the edition's, or is its exam. */
export const CHOOSE_PLAN = 'Choose a lesson plan that is not the exam.';

export type PlaceInput = {
	/** The lesson plan to place at, by id. */
	planId: string;
	/** Why: required, for staff only. */
	reason: string;
	/** The request's revision the placing was made from. */
	revision: number | null;
	/** Who places: their CID, and their name for the card. */
	by: { cid: string; name: string };
	now: Date;
};

export type PlaceResult =
	| { ok: true; plan: { code: string; title: string } }
	| { ok: false; status: 400 | 409 | 503; message: string };

/**
 * The edition to place on: the kept one, or the course's current one. Null
 * when the CMS can't be read, or answers that the kept one isn't there.
 * What the request page's Place offers is read the same way.
 */
export async function editionToPlaceOn(
	env: Partial<Env> | undefined,
	db: Database,
	enrollment: Enrollment,
	now: Date
): Promise<{ edition: CourseEdition | null } | null> {
	try {
		if (enrollment.editionId !== null) {
			const kept = await getKeptEdition(env, db, enrollment, now);
			return kept ? { edition: kept } : null;
		}
		return { edition: await getCurrentEdition(env, db, enrollment.course, now) };
	} catch (err) {
		if (!(err instanceof CmsError)) throw err;
		console.error(
			'[training-tools] the edition could not be read to place a student:',
			err.message
		);
		return null;
	}
}

/**
 * Place the student. The request's stage (`staffRefusal('place', …)`) is the
 * caller's to have checked; everything else is checked here, before anything
 * is written.
 */
export async function placeStudent(
	env: Partial<Env> | undefined,
	db: Database,
	enrollment: Enrollment,
	input: PlaceInput
): Promise<PlaceResult> {
	const reason = input.reason.trim();
	if (!reason) return { ok: false, status: 400, message: SAY_WHY };

	const read = await editionToPlaceOn(env, db, enrollment, input.now);
	if (!read) return { ok: false, status: 503, message: CMS_UNREADABLE };
	const { edition } = read;
	if (!edition || !isPlaceable(edition)) {
		return { ok: false, status: 409, message: noEditionToPlace(enrollment.course) };
	}

	const plans = edition.modules.flatMap((module) => module.lessonPlans);
	const plan = plans.find((p) => p.id === input.planId);
	if (!plan || !mayBeNext(plans, plan.id)) {
		return { ok: false, status: 400, message: CHOOSE_PLAN };
	}
	if (input.revision === null) return { ok: false, status: 409, message: PLACE_STALE };

	const keeps = enrollment.editionId === null;
	const placed = await db
		.update(enrollmentsTable)
		.set({
			...(keeps
				? {
						editionId: edition.version.id,
						editionNumber: edition.version.number,
						editionOwedAt: null
					}
				: {}),
			placedPlanId: plan.id,
			placedReason: reason,
			placedBy: input.by.cid,
			placedAt: input.now,
			creditedPlanIds: creditedBefore(plans, plan.id),
			nextLessonPlanId: plan.id,
			revision: sql`${enrollmentsTable.revision} + 1`,
			updatedAt: input.now
		})
		.where(
			and(
				eq(enrollmentsTable.id, enrollment.id),
				eq(enrollmentsTable.revision, input.revision),
				// The edition read is still the one to place on: none kept since.
				keeps
					? isNull(enrollmentsTable.editionId)
					: eq(enrollmentsTable.editionId, edition.version.id)
			)
		)
		.returning({ id: enrollmentsTable.id });
	if (placed.length === 0) return { ok: false, status: 409, message: PLACE_STALE };

	// The reason is kept apart from the note: only a training admin's timeline reads it.
	await logRequestEvent(db, {
		cid: enrollment.cid,
		event: 'request.placed',
		actor: input.by.cid,
		note: plan.code,
		reason,
		at: input.now
	});

	const config = resolveJiraConfig(env);
	if (config && enrollment.jiraIssueKey) {
		await note(
			config,
			enrollment.jiraIssueKey,
			`Placed at ${plan.code} by ${input.by.name}. The lesson plans before it are credited.`
		);
	}
	return { ok: true, plan: { code: plan.code, title: plan.title } };
}
