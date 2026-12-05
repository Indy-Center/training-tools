import { and, asc, eq, isNotNull, isNull, ne, or } from 'drizzle-orm';
import type { Database } from '$lib/server/db';
import { enrollmentsTable, type Enrollment } from '$lib/db/schema/enrollments';
import { highestCertification } from '$lib/certifications';
import { teacherNamed } from '$lib/teachers';
import { mayExamine } from './examiners';
import { readTrainingShares } from './training-share';
import { getLiveCredentialsByCid } from '$lib/server/certifications';
import { issueUrl } from '$lib/server/jira/client';
import { notify, notifyDelete, notifyEdit, notifyTracked, type Notice } from '$lib/server/notify';
import { getPeople } from '$lib/server/roster';
import {
	getAllCurrentQualifications,
	identityReads,
	requireTeachers,
	type IdentityReads
} from '$lib/server/teachers';
import {
	announcementFor,
	awaitingAuditNotice,
	CLAIMED_BY,
	EXAM_WAITING,
	examReadyNotice,
	examStatus,
	needsCatpNotice,
	type NoticeRequest
} from './notices';

/**
 * Tell the next people in line when a request arrives somewhere they act.
 *
 * Keyed on where the card **is**, like the certification pass: a request whose
 * status differs from `announced_status` has arrived somewhere new, however it
 * got there — a step taken here, or a card dragged on the board. Each arrival is
 * announced once; a retake that leaves Rating Exam and comes back is a new
 * arrival, and is announced again.
 *
 * Run by the cron's last job, by the webhook after a delivery, and after each
 * end-of-course step here.
 *
 * See decisions/0022-notifications-through-larry.md
 */

export type AnnounceResult = {
	/** Requests whose status had moved on since it was last announced. */
	pending: number;
	/** Of those, how many were sent a notice. The rest needed none. */
	announced: number;
	/** Rating exam posts changed to say where the exam stands now, and removed because it is over. */
	examPosts: { updated: number; deleted: number };
};

/** Guards against a backlog after an outage; normally a pass finds one or two. */
const BATCH_SIZE = 25;

/** Everything a notice may need about the people around a request, read once per pass. */
type People = {
	names: Map<string, string>;
	/** CIDs of the evaluators who could claim a request's exam. */
	evaluators: (request: Enrollment) => Promise<string[]>;
	holds: (cid: string) => string | null;
	/** Who TRK's `RE Instructor` value names, by name when they are one of our teachers. */
	examinerName: (request: Pick<Enrollment, 'reInstructor' | 'reInstructorCid'>) => string | null;
};

/** Throws while any teacher's initials can't be read: who a card names would be a guess. */
async function loadPeople(
	db: Database,
	env: Partial<Env> | undefined,
	reads: IdentityReads
): Promise<People> {
	// Whole tables, not `IN (...)` over the requests: D1's 100-parameter limit.
	const [people, teachers, levels, credentials] = await Promise.all([
		getPeople(db),
		requireTeachers(db, reads),
		getAllCurrentQualifications(db),
		getLiveCredentialsByCid(db)
	]);

	return {
		names: new Map([...people].map(([cid, person]) => [cid, person.name])),
		// Whoever could be given the exam, by the request's shares read live: a
		// read with no answer in ten seconds fails, and the saved ones stand in.
		evaluators: async (request) => {
			const { shares } = await readTrainingShares(db, env, request);
			const answers = await Promise.all(
				teachers.map((teacher) =>
					mayExamine(
						request,
						{ part: 'candidate', teacher, levels: levels.get(teacher.cid) ?? new Map() },
						shares
					)
				)
			);
			return teachers.filter((_, index) => answers[index].ok).map((teacher) => teacher.cid);
		},
		holds: (cid) => highestCertification(credentials.get(cid) ?? [])?.code ?? null,
		examinerName: (request) => {
			if (!request.reInstructor?.trim()) return null;
			const teacher = teacherNamed(request, 'examiner', teachers);
			return (teacher && people.get(teacher.cid)?.name) || request.reInstructor.trim();
		}
	};
}

function describe(
	enrollment: Enrollment,
	people: People,
	jiraBaseUrl: string | undefined
): NoticeRequest {
	return {
		name: people.names.get(enrollment.cid) ?? enrollment.submittedName,
		cid: enrollment.cid,
		course: enrollment.course,
		teacher: enrollment.teacher,
		examiner: enrollment.reInstructor,
		issueKey: enrollment.jiraIssueKey,
		issueUrl: issueUrl(jiraBaseUrl, enrollment.jiraIssueKey)
	};
}

/** The notice for an arrival, or null when this status tells nobody. */
async function noticeFor(
	enrollment: Enrollment,
	people: People,
	jiraBaseUrl: string | undefined,
	/** The status it was last announced at: where the card has just come from. */
	from: string | null
): Promise<Notice | null> {
	const request = describe(enrollment, people, jiraBaseUrl);

	switch (announcementFor(enrollment.status)) {
		case 'exam-ready':
			return examReadyNotice(
				{ ...request, availability: enrollment.availability },
				await people.evaluators(enrollment)
			);
		case 'needs-catp':
			return needsCatpNotice(request, from === 'rating-exam');
		case 'awaiting-audit':
			return awaitingAuditNotice({ ...request, holds: people.holds(enrollment.cid) });
		default:
			return null;
	}
}

/** Set `announced_status` only if nobody else has since: two passes can run at once. */
async function mark(db: Database, enrollment: Enrollment, from: string | null, to: string | null) {
	const written = await db
		.update(enrollmentsTable)
		.set({ announcedStatus: to })
		.where(
			and(
				eq(enrollmentsTable.id, enrollment.id),
				from === null
					? isNull(enrollmentsTable.announcedStatus)
					: eq(enrollmentsTable.announcedStatus, from)
			)
		)
		.returning({ id: enrollmentsTable.id });
	return written.length > 0;
}

export async function announceArrivals(
	db: Database,
	env: Partial<Env> | undefined,
	reads: IdentityReads = identityReads(env)
): Promise<AnnounceResult> {
	const pending = await db
		.select()
		.from(enrollmentsTable)
		.where(
			and(
				isNull(enrollmentsTable.withdrawnAt),
				or(
					isNull(enrollmentsTable.announcedStatus),
					ne(enrollmentsTable.announcedStatus, enrollmentsTable.status)
				)
			)
		)
		.orderBy(asc(enrollmentsTable.updatedAt))
		.limit(BATCH_SIZE);

	let people: People | null = null;
	let announced = 0;

	for (const enrollment of pending) {
		// Not over to the TA until the certification is on: the next pass will see
		// it again once it is.
		if (
			announcementFor(enrollment.status) === 'awaiting-audit' &&
			!enrollment.certificationAppliedAt
		) {
			continue;
		}

		const previous = enrollment.announcedStatus;
		const announces = announcementFor(enrollment.status) !== null;

		// Before the claim: this throws while identity can't be asked for
		// teachers' initials, and an arrival claimed by then would never be told.
		if (announces) people ??= await loadPeople(db, env, reads);

		// Claim the arrival first, so a concurrent pass does not announce it too.
		if (!(await mark(db, enrollment, previous, enrollment.status))) continue;

		if (!announces || !people) continue;

		const notice = await noticeFor(enrollment, people, env?.JIRA_BASE_URL, previous);
		if (!notice) continue;

		// The exam post is one this app goes on looking after, so it has to know
		// which message it became.
		const tracked = announcementFor(enrollment.status) === 'exam-ready';
		const { outcome, messageId } = tracked
			? await notifyTracked(env, notice)
			: { outcome: await notify(env, notice), messageId: null };

		if (outcome === 'failed') {
			// Larry refused or could not be reached: put it back for the next pass.
			await mark(db, enrollment, enrollment.status, previous);
			continue;
		}

		if (tracked) {
			// A post left over from an earlier attempt at the exam is replaced by this one.
			if (enrollment.examMessageId) {
				await notifyDelete(env, 'instructors', enrollment.examMessageId);
			}
			await db
				.update(enrollmentsTable)
				.set({ examMessageId: messageId, examMessageStatus: messageId ? EXAM_WAITING : null })
				.where(eq(enrollmentsTable.id, enrollment.id));
		}
		announced += 1;
	}

	const examPosts = await updateExamPosts(db, env, reads, people);

	return { pending: pending.length, announced, examPosts };
}

/**
 * Keep each rating exam's post in the instructors' channel saying where the
 * exam stands, and remove it once the exam is over.
 *
 * Keyed on what the card says, like everything else here: the post is compared
 * with the request's status and examiner on every pass, so a claim, a result or
 * a withdrawal made anywhere — this app or the board — reaches it. Each change
 * is claimed before it is sent, and put back if Larry refuses.
 */
async function updateExamPosts(
	db: Database,
	env: Partial<Env> | undefined,
	reads: IdentityReads,
	people: People | null
): Promise<AnnounceResult['examPosts']> {
	const changed = { updated: 0, deleted: 0 };

	const posts = await db
		.select()
		.from(enrollmentsTable)
		.where(isNotNull(enrollmentsTable.examMessageId));

	for (const enrollment of posts) {
		const messageId = enrollment.examMessageId!;
		const shown = enrollment.examMessageStatus;

		people ??= await loadPeople(db, env, reads);
		const status = examStatus({
			status: enrollment.status,
			withdrawn: enrollment.withdrawnAt !== null,
			examiner: people.examinerName(enrollment)
		});
		if (status === shown) continue;

		// Claim the change first, so a concurrent pass does not make it too.
		const claimed = await db
			.update(enrollmentsTable)
			.set(
				status === null
					? { examMessageId: null, examMessageStatus: null }
					: { examMessageStatus: status }
			)
			.where(
				and(
					eq(enrollmentsTable.id, enrollment.id),
					eq(enrollmentsTable.examMessageId, messageId),
					shown === null
						? isNull(enrollmentsTable.examMessageStatus)
						: eq(enrollmentsTable.examMessageStatus, shown)
				)
			)
			.returning({ id: enrollmentsTable.id });
		if (claimed.length === 0) continue;

		// A claim released, here or on the board: the exam is open again, so it is
		// posted afresh, pinging the evaluators, rather than edited back without a ping.
		if (shown?.startsWith(CLAIMED_BY) && status === EXAM_WAITING) {
			const notice = examReadyNotice(
				{
					...describe(enrollment, people, env?.JIRA_BASE_URL),
					availability: enrollment.availability
				},
				await people.evaluators(enrollment)
			);
			const { outcome, messageId: posted } = await notifyTracked(env, notice);

			if (outcome === 'failed') {
				// The claimed post stays up until the new one is out.
				await db
					.update(enrollmentsTable)
					.set({ examMessageId: messageId, examMessageStatus: shown })
					.where(eq(enrollmentsTable.id, enrollment.id));
			} else {
				// Out, posted or queued (or skipped, with no larry): the claimed post goes,
				// as `announceArrivals` replaces one. Queued rather than posted has no id,
				// and so is never changed afterwards.
				await notifyDelete(env, 'instructors', messageId);
				await db
					.update(enrollmentsTable)
					.set({ examMessageId: posted, examMessageStatus: posted ? EXAM_WAITING : null })
					.where(eq(enrollmentsTable.id, enrollment.id));
				if (outcome === 'sent') changed.updated += 1;
			}
			continue;
		}

		const outcome =
			status === null
				? await notifyDelete(env, 'instructors', messageId)
				: await notifyEdit(
						env,
						messageId,
						examReadyNotice(
							{
								...describe(enrollment, people, env?.JIRA_BASE_URL),
								availability: enrollment.availability
							},
							[],
							status
						)
					);

		if (outcome === 'failed') {
			await db
				.update(enrollmentsTable)
				.set({ examMessageId: messageId, examMessageStatus: shown })
				.where(eq(enrollmentsTable.id, enrollment.id));
		} else if (outcome === 'sent') {
			changed[status === null ? 'deleted' : 'updated'] += 1;
		}
	}

	return changed;
}
