import { redirect } from '@sveltejs/kit';
import { canManageTeachers } from '$lib/utils/permissions';
import { requireSession } from '$lib/server/guards';
import { getPeople, getRosterDiscordIds, getRosterEmails } from '$lib/server/roster';
import { readTeacherRecordsPanel, teacherPanelGradesheets } from '$lib/server/training-records';
import { saveTeacherProfile } from '$lib/server/teachers/save-profile';
import { getTeacherResources } from '$lib/server/cms/teacher-resources';
import { getEnrollment } from '$lib/server/enrollments';
import {
	assignmentsFor,
	getAssignedEnrollments,
	getCurrentQualifications,
	readActiveTeacher,
	requestReads,
	studentRows
} from '$lib/server/teachers';
import {
	courseStanding,
	examListed,
	isCover,
	listedShares,
	teacherActions,
	teacherOffers
} from '$lib/server/enrollments/student-actions';
import { heldRatings } from '$lib/server/enrollments/held-rating';
import { isGradesheetStudent } from '$lib/gradesheet-student';
import { QUALIFICATION_CREDENTIALS, slotSummary } from '$lib/teachers';
import { teacherDrafts } from '$lib/server/lessons/drafts';
import { owesCardMove } from '$lib/server/lessons/card-moves';
import { getGradesheet } from '$lib/server/lessons/gradesheets';
import type { Actions, PageServerLoad } from './$types';

/**
 * A teacher's own dashboard: the students assigned to them, their slots, and
 * the end of each student's course.
 *
 * Open to anyone currently on the teacher roster — which comes from VATUSA's
 * ZID INS/MTR roles, not an identity role. `hooks.server.ts` has already
 * proved there is a session.
 *
 * A teacher can also be a student. Their own enrollment is never listed here
 * (see `assignmentsFor`), and nothing on this page touches their student view.
 *
 * Which cards are theirs goes by their initials, read from identity. While it
 * can't be asked they are shown without initials, and every action refuses.
 */
export const load: PageServerLoad = async ({ locals, platform, url }) => {
	const session = requireSession(locals);
	const { teacher } = await readActiveTeacher(
		locals.db,
		requestReads({ locals, platform }),
		session.user.cid
	);

	if (!teacher) {
		// Managers who are not teachers have the roster instead.
		redirect(303, canManageTeachers(session.roles) ? '/teachers' : '/');
	}

	// Streamed, not awaited: while the CMS is down each read waits out its
	// timeout, and the rest of the page should not wait with it. Hidden, not an
	// error, when the CMS cannot be read: nothing else here depends on it.
	const resources = getTeacherResources(platform?.env, locals.db).catch((err) => {
		console.error('Teacher resources could not be read from the CMS:', err);
		return [];
	});

	const [enrollments, people, qualifications, emails, discordIds, drafts, sharesOf, own] =
		await Promise.all([
			getAssignedEnrollments(locals.db),
			getPeople(locals.db),
			getCurrentQualifications(locals.db, teacher.cid),
			getRosterEmails(locals.db),
			getRosterDiscordIds(locals.db),
			teacherDrafts(locals.db, teacher.cid),
			// The 40% rule, as the CTRS read-back last saved it.
			listedShares(locals.db),
			// The training records they filed; their gradesheets alone when VATUSA
			// can't be read (`vatusaReadable` below).
			teacherPanelGradesheets(locals.db, session, teacher.cid).then((gradesheets) =>
				readTeacherRecordsPanel(locals.db, platform?.env, teacher.cid, {
					now: new Date(),
					gradesheets
				})
			)
		]);
	const draftFor = new Map(drafts.map((draft) => [draft.enrollmentId, draft]));

	// The gradesheet Finish has just filed (`?filed=`), for its own teacher only.
	const filedId = url?.searchParams.get('filed');
	const sheet = filedId ? await getGradesheet(locals.db, filedId) : null;
	const filed =
		sheet && sheet.teacherCid === teacher.cid
			? {
					id: sheet.id,
					plan: sheet.planCode,
					student:
						people.get(sheet.cid)?.name ??
						(await getEnrollment(locals.db, sheet.enrollmentId))?.submittedName ??
						sheet.cid,
					result: sheet.result,
					next: sheet.nextPlanCode,
					// The course it ended still owes the card its move (Jira refused it).
					cardWaiting: owesCardMove(sheet)
				}
			: null;

	const assignments = assignmentsFor(teacher, enrollments);
	// Keyed by plain string: a request's course need not be a credential (Custom Training).
	const levels = new Map<string, (typeof qualifications)[number]['level']>(
		qualifications.map((row) => [row.code, row.level])
	);
	const byId = new Map(enrollments.map((enrollment) => [enrollment.id, enrollment]));

	// Where each of their own students stands: what Mark training complete and
	// Change next lesson wait on, and the next and last lessons their row shows.
	const now = new Date();
	const standings = new Map(
		await Promise.all(
			assignments.students.map(
				async (enrollment) =>
					[enrollment.id, await courseStanding(platform?.env, locals.db, enrollment, now)] as const
			)
		)
	);

	// What each student holds: a holder of their course's rating skips its exam.
	const ratings = await heldRatings(locals.db);

	// What the student-actions module offers on each row.
	const offers = new Map(
		await Promise.all(
			enrollments.map(
				async (enrollment) =>
					[
						enrollment.id,
						await teacherOffers(
							enrollment,
							teacher,
							levels,
							sharesOf(enrollment),
							draftFor.get(enrollment.id) ?? null,
							standings.get(enrollment.id),
							ratings.get(enrollment.cid) ?? null
						)
					] as const
			)
		)
	);

	// The exams this teacher could claim or has claimed, or may not claim by the
	// 40% rule alone (`examListed`).
	const listed = await Promise.all(
		enrollments.map((enrollment) => examListed(enrollment, teacher, levels, sharesOf(enrollment)))
	);
	const exams = enrollments.filter((_, index) => listed[index]);

	// Lessons this teacher has open for students who aren't their own.
	const covers = drafts.flatMap((draft) => {
		const enrollment = byId.get(draft.enrollmentId);
		if (!enrollment || !isCover(enrollment, teacher)) return [];
		return [
			{
				draftId: draft.id,
				plan: draft.planCode,
				cid: enrollment.cid,
				key: enrollment.jiraIssueKey,
				name: people.get(enrollment.cid)?.name ?? enrollment.submittedName ?? enrollment.cid,
				taughtBy: enrollment.teacher
			}
		];
	});

	return {
		filed,
		teacher: {
			cid: teacher.cid,
			status: teacher.status,
			initials: teacher.initials,
			availability: teacher.availability,
			studentMessage: teacher.studentMessage,
			studentSlots: teacher.studentSlots,
			roles: teacher.roles
		},
		records: own.records,
		vatusaReadable: own.readable,
		slots: slotSummary({
			status: teacher.status,
			studentSlots: teacher.studentSlots,
			inTraining: assignments.inTraining
		}),
		// Still listed at the exam stage: the teacher goes on filing reports for
		// practice sessions until the exam is done.
		covers,
		students: studentRows(assignments.students, people).map((row) => {
			const enrollment = byId.get(row.enrollmentId)!;
			const offer = offers.get(enrollment.id)!;
			const standing = standings.get(enrollment.id)!;
			return {
				...row,
				notificationPreference: enrollment.notificationPreference,
				// Their own teacher has to be able to reach them. Only for these rows —
				// this teacher's students — and only where email is how they asked to
				// be reached.
				contactEmail:
					enrollment.notificationPreference === 'email'
						? (emails.get(enrollment.cid) ?? null)
						: null,
				// The same for Discord: the id VATUSA holds, to open a message to them.
				contactDiscordId:
					enrollment.notificationPreference === 'discord'
						? (discordIds.get(enrollment.cid) ?? null)
						: null,
				offer,
				// A gradesheet student's lessons; a student without gradesheets has none.
				gradesheets: isGradesheetStudent(enrollment),
				next: standing.lessons.next
					? {
							code: standing.lessons.next.code,
							title: standing.lessons.next.title,
							repeat: standing.lessons.next.repeat,
							// Its page in the library, to look over before teaching it.
							libraryUrl: standing.lessons.next.libraryUrl
						}
					: null,
				// At the rating exam: the exam's lesson plan in the library.
				examUrl: standing.lessons.examUrl,
				last: standing.lessons.last
					? {
							id: standing.lessons.last.id,
							code: standing.lessons.last.code,
							on: standing.lessons.last.on,
							// As the gradesheet keeps it: `$lib/passing`'s, when it was filed.
							result: standing.lessons.last.result
						}
					: null,
				choices: standing.choices,
				unreadable: standing.unreadable
			};
		}),
		exams: studentRows(exams, people).map((row) => {
			const enrollment = byId.get(row.enrollmentId)!;
			const offer = offers.get(enrollment.id)!;
			// How to reach them, for their examiner alone, who arranges the exam
			// with them: nobody who could only claim it is given it.
			const preference = offer.result ? enrollment.notificationPreference : null;
			return {
				...row,
				taughtBy: enrollment.teacher,
				examiner: enrollment.reInstructor,
				notificationPreference: preference,
				contactEmail: preference === 'email' ? (emails.get(enrollment.cid) ?? null) : null,
				contactDiscordId:
					preference === 'discord' ? (discordIds.get(enrollment.cid) ?? null) : null,
				offer
			};
		}),
		// Whether to show the exams panel when it is empty: only to someone who examines.
		evaluates: [...levels.values()].includes('evaluator'),
		selfAssigned: assignments.selfAssigned !== null,
		qualifications: QUALIFICATION_CREDENTIALS.map((credential) => ({
			code: credential.code,
			name: credential.name,
			level: levels.get(credential.code) ?? null
		})),
		resources
	};
};

export const actions: Actions = {
	/**
	 * Named, like every action in this app — a `default` beside a named action
	 * breaks every POST to the route. `actions.test.ts` pins it.
	 *
	 * Each row's actions, from the student-actions module: Mark training
	 * complete, Claim, Passed and Not passed.
	 */
	...teacherActions,

	/** Their own availability, slots and message to students. */
	updateProfile: async (event) => {
		const session = requireSession(event.locals);
		const { teacher } = await readActiveTeacher(
			event.locals.db,
			requestReads(event),
			session.user.cid
		);
		// Not on the teacher roster: `/teach` is not theirs, and nor is this.
		if (!teacher) redirect(303, '/');
		return saveTeacherProfile(event, teacher, session.user);
	}
};
