import { and, asc, eq, isNull } from 'drizzle-orm';
import type { Database } from '$lib/server/db';
import { gradesheetsTable, shownLines, type GradesheetLine } from '$lib/db/schema/gradesheets';
import { isGrade, type Reason } from '$lib/grading';
import { CLOSED_ENROLLMENT_STATUSES, type Enrollment } from '$lib/db/schema/enrollments';
import { requestRecordsPath } from '$lib/card-page';
import { findCourse } from '$lib/courses';
import { notificationLabel } from '$lib/enrollment-status';
import { isGradesheetStudent } from '$lib/gradesheet-student';
import { outstandingOn, passedOf, planStandings } from '$lib/passing';
import { teacherNamed } from '$lib/teachers';
import { loadCardPage } from '$lib/server/enrollments/card-page';
import { heldRating } from '$lib/server/enrollments/held-rating';
import { stageChoices } from '$lib/server/enrollments/edit-card';
import { ownEdition, ownLessons, ownTimelineSteps } from '$lib/server/enrollments/own-request';
import { openLessons, staffLessons, staffPlacing } from '$lib/server/enrollments/student-actions';
import { examinerChoices } from '$lib/server/enrollments/allow-examiner';
import { staffOffers } from '$lib/staff-actions';
import {
	CANT_TELL,
	readTrainingShares,
	shareText,
	teacherShares
} from '$lib/server/enrollments/training-share';
import { getWaitlistSheet } from '$lib/server/enrollments/waitlist';
import { namedLessons } from '$lib/server/lessons/gradesheets';
import { getPeople } from '$lib/server/roster';
import { readTeachers, type IdentityReads } from '$lib/server/teachers';
import { narrowToRequest, panelGradesheets, readRecordsPanel } from '$lib/server/training-records';

/**
 * Who is looking at a request's page: a training admin, who gets its card,
 * Enrollment details, staff's actions and other facilities' records;
 * `training:students:manage` (`staff`), who gets the card and staff's actions;
 * or a teacher who may open it (the student-actions module says who), who gets
 * none of them. All see the request, its lesson plans and its training
 * records. Who may open it is the route's to check.
 */
export type PageViewer = 'admin' | 'staff' | 'teacher';

/**
 * Everything `/students/[cid]/enrollments/[key]` shows of one request: the
 * request, its TRK card read live and staff's actions on it while it is open
 * (an admin only), where its training stands, and its training records with
 * every gradesheet of the request among them. `session` is who is looking:
 * each gradesheet is linked for them as `gradesheetReader()` says. Its lesson
 * plans are the report page's: `readLessonPlans()`. Every result shown is the
 * gradesheet's stored one; nothing is judged again here.
 */
export async function readEnrollmentPage(
	db: Database,
	env: Partial<Env> | undefined,
	reads: IdentityReads,
	enrollment: Enrollment,
	viewer: PageViewer,
	session: NonNullable<App.Locals['session']>,
	now: Date
) {
	const { cid } = enrollment;
	const key = enrollment.jiraIssueKey!;
	// Staff's view: the card and staff's actions. Only a training admin sees other facilities' records.
	const admin = viewer !== 'teacher';
	const otherFacilities = viewer === 'admin';
	const closed = (CLOSED_ENROLLMENT_STATUSES as readonly string[]).includes(enrollment.status);
	const lessons = await namedLessons(db, enrollment.id);
	const filed = lessons.filter((lesson) => lesson.voided === null);

	const [card, people, teachersRead, sheet, plans, identity, placing, shares] = await Promise.all([
		admin ? loadCardPage(db, env, enrollment) : Promise.resolve(null),
		getPeople(db),
		// Identity is asked only when the card names someone.
		enrollment.teacher || enrollment.reInstructor ? readTeachers(db, reads) : Promise.resolve(null),
		// Staff's actions are the sheet's, on a request the sheet lists, with
		// Change next lesson's choices read for this request alone.
		admin && !closed
			? getWaitlistSheet(db, reads, (row) =>
					row.id === enrollment.id
						? staffLessons(env, db, row, now)
						: Promise.resolve({ lesson: null, choices: [] })
				)
			: Promise.resolve([]),
		// Lesson plans themselves are the report page's (`readLessonPlans()`).
		lessonPlans(env, db, enrollment, filed, null, now),
		reads.lookUp([cid]).then((answers) => {
			const answer = answers.get(cid);
			return {
				pronouns: typeof answer === 'object' ? answer.pronouns : null,
				failed: answer === 'failed'
			};
		}),
		admin && !closed ? staffPlacing(env, db, enrollment, now) : Promise.resolve(null),
		// Who taught them: the 40% rule's shares, a training admin's, as they see other facilities' records.
		otherFacilities ? readTrainingShares(db, env ?? {}, enrollment) : Promise.resolve(null)
	]);

	const teachers = teachersRead?.teachers ?? [];
	const pronouns = identity.pronouns;
	/** Whether identity couldn't be asked: pronouns are left out and teachers show as initials. */
	const identityDown = identity.failed || (teachersRead?.failed.length ?? 0) > 0;

	/** A board value (initials, or `VATUSA`) as the teacher's name, or as it is. */
	const nameOf = (value: string | null, teacher: { cid: string } | null) => {
		if (!value) return null;
		return (teacher && people.get(teacher.cid)?.name) || value;
	};
	// Allow an examiner is a training admin's, at Rating Exam: who may be chosen, and who is allowed.
	const allow =
		viewer === 'admin' && !closed && staffOffers(enrollment).allowExaminer
			? {
					choices: await examinerChoices(
						db,
						reads,
						enrollment,
						(shares ?? { shares: CANT_TELL }).shares
					),
					allowed: (enrollment.allowedExaminers ?? []).map((entry) => ({
						cid: entry.cid,
						name: people.get(entry.cid)?.name ?? entry.cid,
						at: new Date(entry.at)
					}))
				}
			: null;
	// Open lessons are a training admin's to see and discard.
	const open = viewer === 'admin' ? await openLessons(db, enrollment, people, plans.codeOf) : [];
	const examiner = nameOf(enrollment.reInstructor, teacherNamed(enrollment, 'examiner', teachers));
	const timeline = await requestTimeline(db, env, enrollment, session, examiner, now);

	return {
		viewer,
		/**
		 * The request's timeline (`requestTimeline()`): its steps as the
		 * student's own page shows them, a closed request's too, with "Rating
		 * exam not passed" on the card's RE Failed day.
		 */
		timeline,
		/** Identity couldn't be read: the page says names are shown as initials. */
		identityDown,
		person: {
			cid,
			name: people.get(cid)?.name ?? enrollment.submittedName,
			pronouns
		},
		request: {
			id: enrollment.id,
			key,
			course: enrollment.course,
			courseName: findCourse(enrollment.course)?.name ?? enrollment.course,
			status: enrollment.status,
			closed,
			teacher: nameOf(enrollment.teacher, teacherNamed(enrollment, 'teacher', teachers)),
			examiner,
			/** The kept edition, as "S-GC edition 2"; null without gradesheets or while it can't be read. */
			edition: plans.edition,
			requestedAt: enrollment.createdAt,
			since: enrollment.statusSince,
			// Only on an open request.
			availability: closed ? null : enrollment.availability,
			contact: closed ? null : notificationLabel(enrollment.notificationPreference),
			/** The contact option as saved, for the edit dialog's select. */
			contactOption: closed ? null : enrollment.notificationPreference
		},
		/** The fields a held card lacks, as labels; empty when not held. */
		hold: card?.hold ?? [],
		jiraUrl: card?.jiraUrl ?? null,
		/** The card as Jira has it now; null when it couldn't be read (`jiraError`), and for a teacher. */
		card: card?.card ?? null,
		/** The student's roster rating (`heldRating()`), for Edit card's hold warning; null for a teacher. */
		heldRating: admin ? await heldRating(db, cid) : null,
		jiraError: card?.jiraError ?? null,
		// Enrollment details' choices: the card's stage and each move but
		// Completed, and RE Instructor's options.
		stages: card?.card ? stageChoices(card.card.status, card.transitions) : [],
		examiners: card?.examiners ?? [],
		/**
		 * The request as `/waitlist`'s sheet has it, for staff's actions; null for
		 * a teacher, and when it is closed or at Audit, where staff get none.
		 */
		row: sheet.find((row) => row.id === enrollment.id) ?? null,
		/**
		 * Place at a lesson plan (`staffPlacing()`): its choices and the request's
		 * revision, for staff on an open request where it is offered; null otherwise.
		 */
		place: placing,
		/**
		 * Allow an examiner, for a training admin at Rating Exam: the teachers they
		 * may choose (`examinerChoices()`) and those allowed already, each with
		 * when; null otherwise.
		 */
		allow,
		/** Training's Passed: the plans passed or credited of those to pass; null without lesson plans read. */
		progress: plans.progress,
		/** Training's Next: the next lesson plan as the student sees it; null when there is none to show. */
		next: plans.next,
		/**
		 * Who taught them, for a training admin: each teacher's time for the
		 * rating and their share (`teacherShares()`, `shareText()`), from VATUSA
		 * now or as last saved (`from`, `readAt`). Null for anyone else, and when
		 * the rule can't tell.
		 */
		taught:
			shares && shares.shares.known
				? {
						from: shares.from,
						readAt: shares.readAt,
						teachers: teacherShares(shares.shares).map((share) => ({
							cid: share.cid,
							name: people.get(share.cid)?.name ?? share.cid,
							seconds: share.seconds,
							share: shareText(share.percent)
						}))
					}
				: null,
		/**
		 * The latest placing: the plan placed at, by code (null while the edition
		 * can't be read or no longer has it), when, and why, which is for staff only.
		 */
		placed: enrollment.placedAt
			? {
					code: plans.placedCode,
					at: enrollment.placedAt,
					reason: admin ? enrollment.placedReason : null
				}
			: null,
		/**
		 * The lessons teachers have open on the request, each its plan by code
		 * and its teacher, never its content (`openLessons()`): for a training
		 * admin, who may discard each; empty for anyone else.
		 */
		openLessons: open,
		/** What is outstanding on the next lesson, when it is a repeat; null otherwise. */
		outstanding: plans.outstanding,
		vatusaKeySet: Boolean(env?.VATUSA_API_KEY?.trim())
	};
}

/**
 * A request's timeline for staff and teachers (the request's page, the
 * student's page): its steps as the student's own `/` draws them
 * (`ownTimelineSteps()`), at every status. A gradesheet is linked when
 * `session` may read it. A record no gradesheet filed links to the request's
 * records page, where it is listed: `/records/{id}` is the student's own.
 * `examiner` is who examines them, by name, as the caller shows them.
 */
export async function requestTimeline(
	db: Database,
	env: Partial<Env> | undefined,
	enrollment: Enrollment,
	session: NonNullable<App.Locals['session']>,
	examiner: string | null,
	now: Date
) {
	const read = await ownEdition(env, db, enrollment, now);
	const [{ next }, gradesheets] = await Promise.all([
		ownLessons(db, enrollment, read),
		panelGradesheets(db, session, { enrollmentId: enrollment.id })
	]);
	const readable = new Set(gradesheets.filter((sheet) => sheet.linked).map((sheet) => sheet.id));
	const records = enrollment.jiraIssueKey
		? requestRecordsPath(enrollment.cid, enrollment.jiraIssueKey)
		: null;
	const steps = await ownTimelineSteps(env, db, enrollment, read, { examiner, next }, now);
	return steps.map((step) => ({
		...step,
		link: step.key.startsWith('lesson:')
			? readable.has(step.key.slice('lesson:'.length))
				? step.link
				: null
			: step.key.startsWith('record:') && records
				? { href: records, text: 'Training records' }
				: null
	}));
}

/**
 * The Training records panel of a request's records page
 * (`/students/[cid]/enrollments/[key]/records`): VATUSA's records narrowed to
 * the request (`narrowToRequest()`) with every gradesheet of it among them,
 * each linked for `session` as `gradesheetReader()` says. Only a training
 * admin sees other facilities' records. The gradesheets alone, and no lead,
 * when VATUSA can't be read.
 */
export async function readRequestRecords(
	db: Database,
	env: Partial<Env> | undefined,
	enrollment: Enrollment,
	viewer: PageViewer,
	session: NonNullable<App.Locals['session']>,
	now: Date
) {
	const otherFacilities = viewer === 'admin';
	const gradesheets = await panelGradesheets(db, session, { enrollmentId: enrollment.id });
	const records = await readRecordsPanel(db, env, enrollment.cid, {
		otherFacilities,
		now,
		gradesheets
	});
	const narrowed = narrowToRequest(records.records, enrollment, now, otherFacilities);
	return {
		records: narrowed.records,
		/** Whether VATUSA could be read. */
		vatusaReadable: records.readable,
		lead: records.readable ? narrowed.lead : null
	};
}

/**
 * The Lesson plans panel of a request's report page
 * (`/students/[cid]/enrollments/[key]/report`): each plan of the kept edition
 * with its standing and lessons (`lessonPlans()`), linked to its latest
 * gradesheet when `session` may read it (`gradesheetReader()`). Null for a
 * student without gradesheets; `unreadable` while the edition can't be read.
 */
export async function readLessonPlans(
	db: Database,
	env: Partial<Env> | undefined,
	enrollment: Enrollment,
	session: NonNullable<App.Locals['session']>,
	now: Date
) {
	const [lessons, gradesheets] = await Promise.all([
		namedLessons(db, enrollment.id),
		// Only whether each is linked: the panel shows no gradesheet's result.
		panelGradesheets(db, session, { enrollmentId: enrollment.id })
	]);
	const filed = lessons.filter((lesson) => lesson.voided === null);
	const linked = new Set(gradesheets.filter((sheet) => sheet.linked).map((sheet) => sheet.id));
	return (await lessonPlans(env, db, enrollment, filed, linked, now)).plans;
}

/** A plan's latest lesson by its start, the later filed of two with the same; null before any. */
function latestOn<L extends { planId: string; startedAt: Date }>(
	planId: string,
	filed: readonly L[]
): L | null {
	let latest: L | null = null;
	for (const lesson of filed) {
		if (lesson.planId !== planId) continue;
		if (!latest || lesson.startedAt.getTime() >= latest.startedAt.getTime()) latest = lesson;
	}
	return latest;
}

/**
 * The reason on a task's latest grade: the line of the newest gradesheet by
 * start (the one filed later of two with the same start) that graded it. A
 * line with no grade (not observed, blank) is passed over, so an older
 * gradesheet's stands. Null when that line has no reason or none graded the
 * task. `sheets` are the plan's, voided ones left out.
 */
export function reasonFor(
	taskId: string,
	sheets: readonly {
		startedAt: Date;
		lines: readonly Pick<GradesheetLine, 'taskId' | 'mark' | 'reason'>[];
	}[]
): Reason | null {
	let found: { at: number; reason: Reason | null } | null = null;
	for (const sheet of sheets) {
		const line = sheet.lines.find((l) => l.taskId === taskId && isGrade(l.mark));
		if (!line) continue;
		const at = sheet.startedAt.getTime();
		if (!found || at >= found.at) found = { at, reason: line.reason ?? null };
	}
	return found?.reason ?? null;
}

/**
 * A gradesheet student's lesson plans from their kept edition, each with its
 * standing and how many lessons it took (`planStandings()`, from each
 * lesson's stored result), and the items outstanding on their next lesson
 * when it is a repeat (`outstandingOn()`).
 * `filed` is the request's lessons, voided ones left out; each plan links its
 * latest of them when it is one of `linked`, the gradesheets the viewer may
 * read. With `linked` null (the request page, which lists no plan) no plan's
 * row is read: `plans` is null.
 */
async function lessonPlans(
	env: Partial<Env> | undefined,
	db: Database,
	enrollment: Enrollment,
	filed: Awaited<ReturnType<typeof namedLessons>>,
	linked: ReadonlySet<string> | null,
	now: Date
) {
	const unknown = () => null;
	const none = { progress: null, next: null, placedCode: null, codeOf: unknown };
	if (!isGradesheetStudent(enrollment)) {
		return { ...none, plans: null, outstanding: null, edition: null };
	}

	const read = await ownEdition(env, db, enrollment, now);
	const edition = read.edition;
	if (!edition) {
		return { ...none, plans: { unreadable: true, rows: [] }, outstanding: null, edition: null };
	}

	const all = edition.modules.flatMap((module) => module.lessonPlans);
	/** A lesson plan of the kept edition, by id, as its code. */
	const codeOf = (planId: string) => all.find((plan) => plan.id === planId)?.code ?? null;
	const rows = linked
		? planStandings(
				all,
				filed,
				Object.keys(enrollment.lessonPasses ?? {}),
				enrollment.creditedPlanIds ?? []
			).map((row) => {
				const latest = latestOn(row.plan.id, filed);
				return {
					code: row.plan.code,
					title: row.plan.title,
					lessons: row.lessons,
					standing: row.standing,
					/** The plan's latest gradesheet, when the viewer may read it; null otherwise. */
					gradesheet: latest && linked.has(latest.id) ? latest.id : null
				};
			})
		: null;

	const { next } = await ownLessons(db, enrollment, read);
	const plan = next?.repeat ? all.find((p) => p.code === next.code) : undefined;
	const outstanding = plan
		? outstandingOn(plan, (plan.minimum ?? edition.defaultMinimum)?.position ?? null, filed)
		: [];
	// Each item's reason is looked up on its own; which items are outstanding is `outstandingOn()`'s alone.
	const sheets =
		plan && outstanding.length
			? await db
					.select({ startedAt: gradesheetsTable.startedAt, lines: gradesheetsTable.lines })
					.from(gradesheetsTable)
					.where(
						and(
							eq(gradesheetsTable.enrollmentId, enrollment.id),
							eq(gradesheetsTable.lessonPlanId, plan.id),
							isNull(gradesheetsTable.voidedAt)
						)
					)
					.orderBy(asc(gradesheetsTable.filedAt))
			: [];
	const items = outstanding.map((t) => ({
		number: t.task.number,
		name: t.task.name,
		// A hidden met-earlier line (`metBy`, no grade) is no grade: `shownLines()` leaves it out.
		reason: reasonFor(
			t.id,
			sheets.map((sheet) => ({ startedAt: sheet.startedAt, lines: shownLines(sheet.lines) }))
		)
	}));

	return {
		plans: rows ? { unreadable: false, rows } : null,
		outstanding: plan && items.length ? { code: plan.code, items } : null,
		edition: `${edition.course.code} edition ${edition.version.number}`,
		progress: passedOf(all, enrollment),
		next: next ? { code: next.code, title: next.title } : null,
		placedCode: enrollment.placedPlanId ? codeOf(enrollment.placedPlanId) : null,
		codeOf
	};
}
