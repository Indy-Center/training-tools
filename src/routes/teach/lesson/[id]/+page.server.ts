import { error, fail, redirect } from '@sveltejs/kit';
import { and, eq, isNull } from 'drizzle-orm';
import { enrollmentsTable, type Enrollment } from '$lib/db/schema/enrollments';
import { teachersTable } from '$lib/db/schema/teachers';
import {
	LESSON_UNREADABLE,
	STALE_DRAFT,
	eventsAt,
	findPlan,
	outlineEntries,
	parseDraftContent,
	planChanges,
	pointText,
	taskAreas,
	taskRowId
} from '$lib/lesson-draft';
import { FIRST_LESSON, NO_GRADES, tasksStillInPlan } from '$lib/grading';
import { CmsError } from '$lib/server/cms';
import { getCatalogue, type Catalogue, type CourseEdition } from '$lib/server/cms/courseware';
import { getKeptEdition } from '$lib/server/enrollments/edition';
import { requireSession } from '$lib/server/guards';
import { discardDraft, getDraft, saveDraft } from '$lib/server/lessons/drafts';
import { getPeople } from '$lib/server/roster';
import type { Actions, PageServerLoad, RequestEvent } from './$types';

/**
 * A lesson being taught: its draft (`$lib/server/lessons/drafts.ts`), made by
 * Start on `/teach/lesson/new`. The bar, the lesson plan beside its tasks
 * and their grades (`$lib/grading`), the outline's ticks and the grades saved
 * as they change, and Discard. The plan is read from the request's kept edition as it is now,
 * saying what changed since Start.
 *
 * Opened only by the teacher who started it, while they are on the teacher
 * roster; anyone else gets a 404. Nothing else closes it here: a teacher
 * taken off the student, or a student at Needs CATP, still has it.
 */

function notFound(): never {
	error(404, 'Not found');
}

/** The draft, for its own teacher on the roster, and its request: run by the load and each action. */
async function opening(event: Pick<RequestEvent, 'locals' | 'params'>) {
	const session = requireSession(event.locals);
	const { db } = event.locals;
	const draft = await getDraft(db, event.params.id);
	if (!draft || draft.teacherCid !== session.user.cid) notFound();

	const teacher = await db.query.teachersTable.findFirst({
		columns: { cid: true },
		where: and(eq(teachersTable.cid, draft.teacherCid), isNull(teachersTable.removedAt))
	});
	if (!teacher) notFound();

	const request = await db.query.enrollmentsTable.findFirst({
		where: eq(enrollmentsTable.id, draft.enrollmentId)
	});
	if (!request) notFound();
	return { draft, request };
}

/** The request's kept edition, or null when it can't be read. */
async function readEdition(
	event: Pick<RequestEvent, 'locals' | 'platform'>,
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
async function readCatalogue(
	event: Pick<RequestEvent, 'locals' | 'platform'>,
	now: Date
): Promise<Catalogue | null> {
	try {
		return await getCatalogue(event.platform?.env, event.locals.db, now);
	} catch (err) {
		if (!(err instanceof CmsError)) throw err;
		console.error('[training-tools] the catalogue could not be read for a lesson:', err.message);
		return null;
	}
}

export const load: PageServerLoad = async (event) => {
	const { draft, request } = await opening(event);
	const now = new Date();
	const [edition, catalogue, people] = await Promise.all([
		readEdition(event, request, now),
		readCatalogue(event, now),
		getPeople(event.locals.db)
	]);

	const started = draft.planAsStarted;
	const current = edition ? findPlan(edition, draft.lessonPlanId) : null;
	const plan = current ?? started?.plan ?? null;
	if (!plan) error(503, LESSON_UNREADABLE);

	const changes =
		edition && started
			? planChanges(
					started,
					{ plan: current, defaultMinimum: edition.defaultMinimum },
					draft.scenarioId
				)
			: [];
	const scale = edition?.scale ?? started?.scale ?? null;
	const minimum =
		plan.minimum ?? (edition ? edition.defaultMinimum : started?.defaultMinimum) ?? null;

	// A retired scenario, or one taken out since, stays chosen.
	const scenario = draft.scenarioId
		? (current?.scenarios.find((s) => s.id === draft.scenarioId) ??
			started?.plan.scenarios.find((s) => s.id === draft.scenarioId) ??
			null)
		: null;
	const callsign = (id: string) =>
		catalogue?.positions.find((position) => position.id === id)?.callsign ?? null;

	// A draft saved before grading has no grades. With the edition read, a task taken out of the
	// plan takes its grade with it; with it unreadable, nothing is dropped.
	const saved = parseDraftContent(draft.content) ?? { outline: {}, grades: NO_GRADES };
	const content = edition
		? { ...saved, grades: tasksStillInPlan(saved.grades, plan.tasks) }
		: saved;

	return {
		draft: {
			id: draft.id,
			revision: draft.revision,
			content,
			startedAt: draft.startedAt.toISOString(),
			location: draft.location
		},
		student: {
			cid: request.cid,
			name: people.get(request.cid)?.name ?? request.submittedName,
			course: request.course
		},
		plan: {
			code: plan.code,
			title: plan.title,
			time: plan.time,
			minimum: minimum ? pointText(minimum) : null
		},
		changes,
		scale: scale?.points ?? [],
		minimumPosition: minimum?.position ?? null,
		areas: taskAreas(plan, catalogue),
		tasks: plan.tasks.map((t) => ({
			id: t.id,
			rowId: taskRowId(t.id),
			name: t.task.name,
			required: t.required,
			// Whether it takes a grade (`isGraded`).
			statements: t.statements
		})),
		// No gradesheet is filed yet, so every lesson is a first one; filing will say otherwise.
		earlier: FIRST_LESSON,
		outline: outlineEntries(plan),
		resources: plan.resources.map(({ id, title, url, note }) => ({ id, title, url, note })),
		scenario: scenario && {
			name: scenario.name,
			difficulty: draft.difficulty,
			studentPosition: callsign(scenario.studentPosition),
			teacherPosition: callsign(scenario.teacherPosition),
			atctrainer: scenario.atctrainer,
			events: eventsAt(scenario, draft.difficulty)
		}
	};
};

export const actions: Actions = {
	/**
	 * Save the outline's ticks and the grades, made from the revision the page last had.
	 * Answers the new revision; a 409 with the stale message when another tab
	 * saved first.
	 */
	save: async (event) => {
		const { draft } = await opening(event);
		const form = await event.request.formData();
		const revision = Number(form.get('revision'));
		let content = null;
		try {
			content = parseDraftContent(JSON.parse(String(form.get('content'))));
		} catch {
			content = null;
		}
		if (!Number.isInteger(revision) || !content) {
			return fail(400, { error: 'This save could not be read.' });
		}

		const result = await saveDraft(
			event.locals.db,
			{ id: draft.id, teacherCid: draft.teacherCid, revision, content },
			new Date()
		);
		if (result.saved) return { revision: result.revision };
		if (result.stale) return fail(409, { error: STALE_DRAFT });
		notFound();
	},

	/** Discard this lesson: the draft is deleted, nothing kept, and the teacher goes back to `/teach`. */
	discard: async (event) => {
		const { draft } = await opening(event);
		await discardDraft(event.locals.db, draft.id, draft.teacherCid);
		redirect(303, '/teach');
	}
};
