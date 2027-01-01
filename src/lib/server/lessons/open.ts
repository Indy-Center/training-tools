/**
 * Opening a lesson's draft, for the lesson's page and Finish alike: who may,
 * and the plan, scale and minimum it is taught and graded on.
 */
import { error } from '@sveltejs/kit';
import { and, eq, isNull } from 'drizzle-orm';
import { enrollmentsTable, type Enrollment } from '$lib/db/schema/enrollments';
import { lessonDraftsTable, type LessonDraft } from '$lib/db/schema/lessons';
import { teachersTable } from '$lib/db/schema/teachers';
import { NO_GRADES, tasksStillInPlan } from '$lib/grading';
import { findPlan, parseDraftContent, planAsStarted, type PlanAsStarted } from '$lib/lesson-draft';
import { CmsError } from '$lib/server/cms';
import { getCatalogue, type Catalogue, type CourseEdition } from '$lib/server/cms/courseware';
import type { Database } from '$lib/server/db';
import { getKeptEdition } from '$lib/server/enrollments/edition';
import { requireSession } from '$lib/server/guards';
import { getDraft } from './drafts';

type Opening = { locals: App.Locals; params: { id: string } };
type Reading = { locals: { db: Database }; platform?: Readonly<App.Platform> | undefined };

/**
 * The draft and its request, for the teacher who started it while they are on
 * the teacher roster; anyone else gets a 404. Run by each load and action.
 */
export async function openDraft(
	event: Opening
): Promise<{ draft: LessonDraft; request: Enrollment }> {
	const session = requireSession(event.locals);
	const { db } = event.locals;
	const draft = await getDraft(db, event.params.id);
	if (!draft || draft.teacherCid !== session.user.cid) error(404, 'Not found');

	const teacher = await db.query.teachersTable.findFirst({
		columns: { cid: true },
		where: and(eq(teachersTable.cid, draft.teacherCid), isNull(teachersTable.removedAt))
	});
	if (!teacher) error(404, 'Not found');

	const request = await db.query.enrollmentsTable.findFirst({
		where: eq(enrollmentsTable.id, draft.enrollmentId)
	});
	if (!request) error(404, 'Not found');
	return { draft, request };
}

/** The request's kept edition, or null when it can't be read. */
async function readEdition(
	event: Reading,
	request: Enrollment,
	now: Date
): Promise<CourseEdition | null> {
	try {
		return await getKeptEdition(event.platform?.env, event.locals.db, request, now);
	} catch (err) {
		if (!(err instanceof CmsError)) throw err;
		console.error('[training-tools] the edition could not be read for a lesson:', err.message);
		return null;
	}
}

/** The catalogue, for task areas, Read lines and positions; null when it can't be read. */
async function readCatalogue(event: Reading, now: Date): Promise<Catalogue | null> {
	try {
		return await getCatalogue(event.platform?.env, event.locals.db, now);
	} catch (err) {
		if (!(err instanceof CmsError)) throw err;
		console.error('[training-tools] the catalogue could not be read for a lesson:', err.message);
		return null;
	}
}

/**
 * What a draft's lesson is taught and graded on, read now: the plan from the
 * request's kept edition as it is (`current`), else as it was at Start; the
 * scale and the minimum the same way; the scenario chosen, which stays chosen
 * when retired or taken out; and the draft's content. `plan` is null when
 * neither the edition nor what was kept at Start has it.
 *
 * A draft saved before grading has no grades. With the edition read, a task
 * taken out of the plan takes its grade with it; with it unreadable, nothing
 * is dropped.
 */
export async function readLesson(
	event: Reading,
	draft: LessonDraft,
	request: Enrollment,
	now: Date
) {
	const [edition, catalogue] = await Promise.all([
		readEdition(event, request, now),
		readCatalogue(event, now)
	]);

	const started = draft.planAsStarted;
	const current = edition ? findPlan(edition, draft.lessonPlanId) : null;
	// What the plan was when last read: where it stands once the edition loses it.
	const seen = await keepLastSeen(event.locals.db, draft, edition, current);
	const last = seen ?? started;
	const plan = current ?? last?.plan ?? null;
	const scale = edition?.scale ?? last?.scale ?? null;
	const minimum =
		plan?.minimum ?? (edition ? edition.defaultMinimum : last?.defaultMinimum) ?? null;
	const scenario = draft.scenarioId
		? (current?.scenarios.find((s) => s.id === draft.scenarioId) ??
			last?.plan.scenarios.find((s) => s.id === draft.scenarioId) ??
			null)
		: null;

	const saved = parseDraftContent(draft.content) ?? { outline: {}, grades: NO_GRADES };
	const content =
		edition && plan ? { ...saved, grades: tasksStillInPlan(saved.grades, plan.tasks) } : saved;

	return { edition, catalogue, started, seen, current, plan, scale, minimum, scenario, content };
}

/**
 * Keep the plan and scale as the edition has them now, when it has the plan
 * and what is kept is not that: an add-only copy, written alone so a save's
 * revision is not moved. Returns the copy as it stood before this read, which
 * is the one that names a task taken out since; null until a read has found
 * the plan.
 */
async function keepLastSeen(
	db: Database,
	draft: LessonDraft,
	edition: CourseEdition | null,
	current: unknown
): Promise<PlanAsStarted | null> {
	if (!edition || !current) return draft.planLastSeen;
	const now = planAsStarted(edition, draft.lessonPlanId);
	if (!now) return draft.planLastSeen;
	if (JSON.stringify(now) === JSON.stringify(draft.planLastSeen)) return draft.planLastSeen;
	await db
		.update(lessonDraftsTable)
		.set({ planLastSeen: now })
		.where(eq(lessonDraftsTable.id, draft.id));
	return draft.planLastSeen;
}
