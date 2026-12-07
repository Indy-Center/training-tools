import { fail, redirect } from '@sveltejs/kit';
import {
	AVAILABILITY_CLOSED,
	availabilitySaved,
	saveAvailability
} from '$lib/server/enrollments/availability';
import { getWaitlistPosition, withdrawEnrollment } from '$lib/server/enrollments';
import { enrol } from '$lib/server/enrollments/enrol';
import { getOwnStanding } from '$lib/server/enrollments/own-standing';
import { toFacilityDate } from '$lib/server/jira/progress';
import { requireSession } from '$lib/server/guards';
import { hasRecordsToShow } from '$lib/server/own-records';
import {
	ownEdition,
	ownLessons,
	ownRequestPeople,
	ownTimelineSteps
} from '$lib/server/enrollments/own-request';
import { getActiveTeacher, requestReads } from '$lib/server/teachers';
import { loadTrainingContext } from '$lib/server/training-flow';
import { validateEnrollment, type EnrollmentErrors } from '$lib/enrollment';
import { findCredential, highestCertification } from '$lib/certifications';
import { TERMS_VERSION } from '$lib/content/enrollment';
import { asksForStudentView, hasFinishedTraining, isDueTier2 } from '$lib/training-flow';
import { displayName, email } from '$lib/user';
import { settledPlans } from '$lib/passing';
import type { ExtraCourse } from '$lib/home-panels';
import type { Actions, PageServerLoad } from './$types';

/**
 * The default view: what a member sees depends on whether they have a request
 * open, and if not, on where they stand with the roster. `resolveTrainingFlow()`
 * decides which; this load gathers what that view draws.
 *
 * `/` is the one page reachable signed out, so the load has to cope with
 * `locals.session` being null — and so do the actions below.
 *
 * For a teacher with nothing left to take as a student, the site opens on
 * `/teach` instead. This page is still theirs to visit — the header links to it
 * with `?view=student`, which is what gets past the redirect.
 *
 * See decisions/0019-default-view-by-enrollment-state.md
 */
export const load: PageServerLoad = async ({ locals, url, platform }) => {
	const reads = requestReads({ locals, platform });
	const session = locals.session;
	if (!session) {
		return {
			flow: null,
			rosterMember: null,
			consolidation: null,
			tier2Due: false,
			finished: null,
			extraCourses: [] as ExtraCourse[],
			nextCourse: null,
			courseOptions: [],
			request: null,
			enroll: null,
			hasRecords: false
		};
	}

	const {
		flow,
		rosterMember,
		openEnrollment,
		held,
		heldForNext,
		finished,
		consolidation,
		nextCourse,
		courseOptions,
		ratingShort
	} = await loadTrainingContext(locals);

	// The teacher lookup only runs for someone who has finished, so it costs
	// everyone else nothing. A course at Audit counts as held here.
	if (
		!asksForStudentView(url) &&
		hasFinishedTraining({ hasOpenRequest: openEnrollment !== null, held: heldForNext }) &&
		(await getActiveTeacher(locals.db, session.user.cid))
	) {
		redirect(303, '/teach');
	}

	const now = new Date();
	const own = openEnrollment
		? await (async () => {
				const read = await ownEdition(platform?.env, locals.db, openEnrollment, now);
				const [people, lessons] = await Promise.all([
					// Paused, the page draws no teacher panel, so their bio isn't read.
					ownRequestPeople(platform?.env, locals.db, reads, openEnrollment, {
						paused: flow === 'left-home-roster' || flow === 'back-on-home-roster'
					}),
					ownLessons(locals.db, openEnrollment, read)
				]);
				const timeline = await ownTimelineSteps(
					platform?.env,
					locals.db,
					openEnrollment,
					read,
					{
						examiner: people.examiner?.name ?? people.examiner?.initials ?? null,
						next: lessons.next
					},
					now
				);
				// Credit counts as a pass does; with no edition read, the passes and credits as kept.
				const plans = read.edition?.modules.flatMap((module) => module.lessonPlans);
				const passed = plans
					? settledPlans(plans, openEnrollment).size > 0
					: Object.keys(openEnrollment.lessonPasses ?? {}).length > 0 ||
						(openEnrollment.creditedPlanIds ?? []).length > 0;
				return { people, lessons, timeline, passed };
			})()
		: null;

	return {
		flow,
		// Any Indy Center training record of theirs, as the header's link: /records waits for it.
		hasRecords: await hasRecordsToShow(locals.db, platform?.env, session.user.cid, { now }),
		consolidation,
		rosterMember: rosterMember ? { membership: rosterMember.membership } : null,
		// Leads the extra-courses and visitor views; `/enroll/tier-2` gates on the same test.
		tier2Due: rosterMember !== null && isDueTier2(heldForNext),
		// The course just finished, at Audit: the line of congratulations above the next view.
		finished,
		// The optional courses this member may take, shown to anyone on the roster. None are read yet.
		extraCourses: [] as ExtraCourse[],
		// The next course in their progression, and the one consolidation is holding back.
		nextCourse,
		// What the enroll view offers: that course, and sometimes one beside it.
		courseOptions,
		// Deliberately excludes jiraIssueKey and jiraSyncError: whether the issue
		// has been filed yet is our problem, not something to worry a student with.
		// Deliberately no CID, the student's or a teacher's (decision 0051).
		request:
			openEnrollment && own
				? {
						id: openEnrollment.id,
						course: openEnrollment.course,
						status: openEnrollment.status,
						availability: openEnrollment.availability,
						notificationPreference: openEnrollment.notificationPreference,
						// Set while a roster removal can still be undone: what the paused
						// copy tells them to be back by, as a facility day (`YYYY-MM-DD`) so
						// the server and the browser show the same date.
						restoreBy: openEnrollment.restoreBy ? toFacilityDate(openEnrollment.restoreBy) : null,
						// Jira holds initials; the student is shown who that is.
						...own.people,
						waitlist:
							openEnrollment.status === 'waitlist'
								? await getWaitlistPosition(locals.db, openEnrollment)
								: null,
						lessons: own.lessons,
						// "Your training request": its steps, with a line per lesson.
						timeline: own.timeline,
						// Whether withdrawing gives up a lesson plan passed: the confirmation says so.
						passedLessons: own.passed
					}
				: null,
		enroll:
			flow === 'enroll' && rosterMember
				? {
						// Shown back to the student as "this is what we send on your behalf".
						controller: {
							cid: session.user.cid,
							name: displayName(session.user),
							rating: ratingShort
						},
						// Shown beside the course so the student can see what it was based on.
						credentials: {
							certification: highestCertification(held)?.code ?? null,
							endorsements: held
								.filter((code) => findCredential(code)?.kind === 'endorsement')
								.sort()
						},
						// Their own, shown beside "Contact by": the address a teacher would
						// write to, and whether identity holds a Discord account for them.
						contact: {
							email: rosterMember.email ?? email(session.user) ?? null,
							discordLinked: session.user.discordId !== null
						}
					}
				: null
	};
};

/**
 * `/` is on the public allowlist in `hooks.server.ts`, so unlike every other
 * route its actions can be reached with no session. Each one starts with
 * `requireSession()`.
 *
 * Both actions are **named**, and that is not a style choice: SvelteKit throws
 * "When using named actions, the default action cannot be used" if `default`
 * appears alongside any named action, which breaks every POST to this route.
 * Adding `withdraw` next to a `default` action is exactly how that happened.
 */
export const actions: Actions = {
	/**
	 * The page only shows the form to a home controller who may enroll, but that
	 * is presentation: a form action runs before any load, so it checks again.
	 */
	enroll: async ({ locals, request, platform }) => {
		const session = requireSession(locals);
		const { flow, rosterMember, openEnrollment, consolidation, courseOptions, ratingShort } =
			await loadTrainingContext(locals);

		// One course at a time. Guards against a double submit and against a second
		// tab that was opened before the first request landed.
		if (openEnrollment) {
			return fail(409, {
				formError: 'You already have an open training request.'
			});
		}

		if (consolidation?.status === 'unknown') {
			return fail(503, {
				formError:
					"We couldn't check your controlling hours with VATSIM. Please try again in a few minutes."
			});
		}

		// Anyone else outside the enroll branch has nothing to submit here.
		if (flow !== 'enroll' || !rosterMember) redirect(303, '/');

		const data = await request.formData();
		const input = {
			course: data.get('course') ?? undefined,
			notificationPreference: data.get('notificationPreference') ?? undefined,
			availability: data.get('availability') ?? undefined
		};
		const agreed = data.get('agreed') === 'on';

		// The form offers the next course in their progression, and sometimes one
		// beside it. Checked against the context rather than trusted from the
		// field, so a hand-built POST cannot enroll in anything else — and a page
		// left open while their certifications changed is told to reload rather
		// than filed for the wrong one.
		const course = courseOptions.find((option) => option === input.course);
		// What they typed, to show a refused form again as they left it.
		const typed = {
			notificationPreference: String(input.notificationPreference ?? ''),
			availability: String(input.availability ?? ''),
			agreed
		};
		if (!course) {
			// With a choice on offer, sending none is a box left unticked.
			if (courseOptions.length > 1 && !input.course) {
				const errors: EnrollmentErrors = { course: 'Choose the course you want to take.' };
				// `agreedError` only so both refused forms have the same shape for the page.
				return fail(400, { errors, agreedError: undefined, values: { ...typed, course: '' } });
			}
			return fail(409, {
				formError:
					'The course you can enroll in has changed. Reload this page to see your next course.'
			});
		}

		let validation = validateEnrollment(input);
		// A Discord message needs an account to send it to: identity's, linked on
		// their profile. The form disables the choice; a POST can still carry it.
		if (
			validation.ok &&
			validation.values.notificationPreference === 'discord' &&
			!session.user.discordId
		) {
			validation = {
				ok: false,
				errors: {
					notificationPreference:
						'Link a Discord account on your Indy Center profile first, or choose Email.'
				}
			};
		}

		// Checked here rather than relying on the checkbox's `required`, for the
		// same reason the rest of the form is: the browser attribute is a
		// convenience and a POST can arrive without ever rendering the page.
		if (!validation.ok || !agreed) {
			return fail(400, {
				errors: validation.ok ? {} : validation.errors,
				agreedError: agreed ? undefined : 'Please confirm you have read what we ask of you.',
				values: { ...typed, course }
			});
		}

		// The row, the card, the earlier-pass check and the training admins' notice:
		// shared with staff's `/waitlist/enroll`. It reads their standing again.
		const result = await enrol(locals.db, platform, {
			cid: session.user.cid,
			course,
			submittedName: displayName(session.user),
			submittedRating: ratingShort,
			availability: validation.values.availability,
			notificationPreference: validation.values.notificationPreference,
			agreedAt: new Date(),
			agreedTermsVersion: TERMS_VERSION
		});
		if (!result.ok) {
			return fail(409, { formError: 'You already have an open training request.' });
		}

		// Redirect regardless of whether Jira accepted it: the request is recorded,
		// and the cron files anything that didn't make it. Post/redirect/get so a
		// refresh can't submit twice.
		redirect(303, '/');
	},

	/**
	 * A student's own availability, until training ends. Scoped by CID, so a
	 * guessed id changes nobody else's. Refusals answer `availabilityError`.
	 */
	editAvailability: async ({ locals, request, platform }) => {
		requireSession(locals);
		const data = await request.formData();
		const id = data.get('id');

		// The request open to them, as the page decides it: never one at Audit.
		const own = (await getOwnStanding(locals)).open;
		if (!own || own.id !== id) return fail(404, { availabilityError: AVAILABILITY_CLOSED });

		const result = await saveAvailability(
			locals.db,
			platform?.env,
			own,
			data.get('availability'),
			{ kind: 'student' },
			requestReads({ locals, platform })
		);
		if (!result.ok) return fail(result.status, { availabilityError: result.message });

		return { availabilitySaved: availabilitySaved(null, result.told) };
	},

	/**
	 * Deliberately not gated on the training flow. Withdrawing only ever touches
	 * the caller's own request (scoped by CID below), so there is nothing to
	 * protect — and giving a place back must never wait on a VATSIM lookup.
	 */
	withdraw: async ({ locals, request, platform }) => {
		const session = requireSession(locals);

		const data = await request.formData();
		const id = data.get('id');

		if (typeof id !== 'string' || !id) {
			return fail(400, { formError: 'Could not work out which request to withdraw.' });
		}

		// Scoped by CID inside, so a guessed id cannot withdraw someone else's.
		const result = await withdrawEnrollment(locals.db, platform?.env, id, session.user.cid);

		// Paused by a roster removal: it waits for its student to come back, as it is.
		if (result === 'paused') return fail(409, { formError: 'Your request is paused.' });
		// At Audit: closed to them, their training done (decisions/0050).
		if (result === 'finished') {
			return fail(409, {
				formError: 'Your training is finished, so there is nothing to withdraw.'
			});
		}
		if (result === 'gone') return fail(404, { formError: 'That request is no longer open.' });

		redirect(303, '/');
	}
};
