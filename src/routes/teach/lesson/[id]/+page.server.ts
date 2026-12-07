import { error, fail, redirect } from '@sveltejs/kit';
import {
	LESSON_UNREADABLE,
	STALE_DRAFT,
	eventsAt,
	outlineEntries,
	parseDraftContent,
	planChanges,
	pointText,
	taskAreas,
	taskRowId
} from '$lib/lesson-draft';
import { earlierOn } from '$lib/passing';
import { discardDraft, saveDraft } from '$lib/server/lessons/drafts';
import { filedLessons } from '$lib/server/lessons/gradesheets';
import { openDraft, readLesson } from '$lib/server/lessons/open';
import { getPeople } from '$lib/server/roster';
import type { Actions, PageServerLoad } from './$types';

/**
 * A lesson being taught: its draft (`$lib/server/lessons/drafts.ts`), made by
 * Start on `/teach/lesson/new`. The bar, the lesson plan beside its tasks
 * and their grades (`$lib/grading`), the outline's ticks and the grades saved
 * as they change, and Discard. The plan is read from the request's kept edition as it is now,
 * saying what changed since Start.
 *
 * Opened only by the teacher who started it, while they are on the teacher
 * roster; anyone else gets a 404 (`openDraft`). Nothing else closes it here: a
 * teacher taken off the student, or a student at Needs CATP, still has it.
 */

export const load: PageServerLoad = async (event) => {
	const { draft, request } = await openDraft(event);
	const [lesson, people, filed] = await Promise.all([
		readLesson(event, draft, request, new Date()),
		getPeople(event.locals.db),
		filedLessons(event.locals.db, request.id)
	]);
	const { edition, catalogue, started, seen, current, plan, scale, minimum, scenario, content } =
		lesson;
	if (!plan) error(503, LESSON_UNREADABLE);

	const changes =
		edition && started
			? planChanges(
					started,
					{ plan: current, defaultMinimum: edition.defaultMinimum },
					draft.scenarioId,
					seen
				)
			: [];
	const callsign = (id: string) =>
		catalogue?.positions.find((position) => position.id === id)?.callsign ?? null;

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
			key: request.jiraIssueKey,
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
		// What the lessons already filed for the request say to this one: every one counts as
		// earlier here; Finish goes by the Start it is given.
		earlier: earlierOn(plan, minimum?.position ?? null, filed),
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
		const { draft } = await openDraft(event);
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
		error(404, 'Not found');
	},

	/** Discard this lesson: the draft is deleted, nothing kept, and the teacher goes back to `/teach`. */
	discard: async (event) => {
		const { draft } = await openDraft(event);
		await discardDraft(event.locals.db, draft.id, draft.teacherCid);
		redirect(303, '/teach');
	}
};
