/**
 * A lesson being taught (`/teach/lesson/[id]`): what its draft saves, the
 * plan as the page draws it, and what an edit to the edition changed since
 * the lesson started. Plain functions, for the page, its load and its save.
 */
import type {
	Catalogue,
	CourseEdition,
	GradePoint,
	GradingScale,
	LessonPlan,
	OutlineItem,
	Scenario,
	ScenarioEvent
} from '$lib/server/cms/courseware-schema';
import { SCENARIO_DIFFICULTIES, type ScenarioDifficulty } from '$lib/db/schema/lessons';
import type { TaskArea, TaskCitation } from '$lib/components/lessons/task-rows';

/** Refuses a save made from a revision that is no longer the latest. */
export const STALE_DRAFT = 'This lesson was changed in another tab. Reload to carry on.';

/** Shown in place of a lesson when neither its edition nor what was kept at Start can be read. */
export const LESSON_UNREADABLE = "This lesson can't be opened right now: the course can't be read.";

/** What a draft saves as the teacher works: the outline's ticks, by item id (only ticked ones). */
export type DraftContent = { outline: Record<string, true> };

/** The most outline ticks a save takes: far more than any outline has. */
const MAX_TICKS = 1000;

/**
 * A draft's content as sent by a page or kept by a browser, checked: null when
 * it isn't one. Unticked items are dropped, so two contents that tick the
 * same items are equal (`sameContent`).
 */
export function parseDraftContent(value: unknown): DraftContent | null {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
	const outline = (value as { outline?: unknown }).outline ?? {};
	if (!outline || typeof outline !== 'object' || Array.isArray(outline)) return null;
	const entries = Object.entries(outline);
	if (entries.length > MAX_TICKS) return null;
	const ticks: Record<string, true> = {};
	for (const [id, ticked] of entries) {
		if (typeof ticked !== 'boolean' || id === '' || id.length > 200) return null;
		if (ticked) ticks[id] = true;
	}
	return { outline: ticks };
}

/** Whether two contents say the same. */
export function sameContent(a: DraftContent, b: DraftContent): boolean {
	const ids = (content: DraftContent) => Object.keys(content.outline).sort().join('\n');
	return ids(a) === ids(b);
}

/** What the browser keeps of a draft until the server has it: the content, and the revision it was made from. */
export type BrowserCopy = { revision: number; content: DraftContent };

/**
 * The content to restore from the browser's copy, or null. A copy is newer
 * than the server's draft when it was made from the draft's latest revision
 * and says something else: a change the server never got. A copy from an
 * older revision has been overtaken by a save from elsewhere.
 */
export function restoredContent(
	copy: unknown,
	server: { revision: number; content: DraftContent }
): DraftContent | null {
	if (!copy || typeof copy !== 'object') return null;
	const { revision, content } = copy as Partial<BrowserCopy>;
	if (revision !== server.revision) return null;
	const parsed = parseDraftContent(content);
	if (!parsed || sameContent(parsed, server.content)) return null;
	return parsed;
}

/** The lesson plan and the scale as they were at Start, kept on the draft. */
export type PlanAsStarted = {
	plan: Omit<LessonPlan, 'body'>;
	scale: GradingScale | null;
	defaultMinimum: GradePoint | null;
};

/** What a draft keeps of its plan at Start; null when the edition has no such plan. */
export function planAsStarted(edition: CourseEdition, planId: string): PlanAsStarted | null {
	const plan = findPlan(edition, planId);
	if (!plan) return null;
	const { body: _body, ...rest } = plan;
	return { plan: rest, scale: edition.scale, defaultMinimum: edition.defaultMinimum };
}

/** A lesson plan of an edition, by its id. */
export function findPlan(edition: CourseEdition, planId: string): LessonPlan | null {
	for (const module of edition.modules) {
		const plan = module.lessonPlans.find((p) => p.id === planId);
		if (plan) return plan;
	}
	return null;
}

/** Minutes as h:mm. */
export function hm(minutes: number): string {
	return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}`;
}

/** A grade point as shown: its number, or its label when it has none. */
export function pointText(point: GradePoint): string {
	return String(point.number ?? point.label);
}

/** The events of a scenario taught at this difficulty: its own and every easier one's. All of them with no difficulty. */
export function eventsAt(
	scenario: Pick<Scenario, 'events'>,
	difficulty: ScenarioDifficulty | null
): ScenarioEvent[] {
	if (!difficulty) return scenario.events;
	const level = SCENARIO_DIFFICULTIES.indexOf(difficulty);
	return scenario.events.filter((e) => SCENARIO_DIFFICULTIES.indexOf(e.difficulty) <= level);
}

type Plan = Omit<LessonPlan, 'body'>;

/**
 * What changed in the lesson plan since the lesson started, one sentence
 * each, in the page's order; none when nothing did. `now` is null when the
 * edition no longer has the plan. The chosen scenario, if any, is followed
 * too: retired or taken out, it stays chosen.
 */
export function planChanges(
	started: PlanAsStarted,
	now: { plan: Plan | null; defaultMinimum: GradePoint | null },
	scenarioId: string | null
): string[] {
	const before = started.plan;
	const after = now.plan;
	if (!after) {
		return [
			'This lesson plan is no longer in the course edition. It is shown as it was when the lesson started.'
		];
	}
	const changes: string[] = [];
	const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

	if (before.code !== after.code || before.title !== after.title) {
		changes.push(`It is now called ${after.code} ${after.title}.`);
	}
	if (before.time !== after.time) {
		const time = (t: number | null) => (t === null ? 'none' : hm(t));
		changes.push(`Its planned time is now ${time(after.time)} (was ${time(before.time)}).`);
	}
	const minimum = (plan: Plan, fallback: GradePoint | null) => {
		const point = plan.minimum ?? fallback;
		return point ? pointText(point) : 'none';
	};
	const minBefore = minimum(before, started.defaultMinimum);
	const minAfter = minimum(after, now.defaultMinimum);
	if (minBefore !== minAfter) {
		changes.push(`Its minimum grade is now ${minAfter} (was ${minBefore}).`);
	}

	const named = (t: Plan['tasks'][number]) => `${t.task.number} ${t.task.name}`;
	const list = (tasks: Plan['tasks']) => tasks.map(named).join(', ');
	const ids = (tasks: Plan['tasks']) => new Set(tasks.map((t) => t.id));
	const added = after.tasks.filter((t) => !ids(before.tasks).has(t.id));
	const removed = before.tasks.filter((t) => !ids(after.tasks).has(t.id));
	const changed = after.tasks.filter((t) => {
		const was = before.tasks.find((b) => b.id === t.id);
		return was && !same(was, t);
	});
	if (added.length) changes.push(`Tasks added: ${list(added)}.`);
	if (removed.length) changes.push(`Tasks taken out: ${list(removed)}.`);
	if (changed.length) changes.push(`Tasks changed: ${list(changed)}.`);

	if (!same(before.outline, after.outline)) changes.push('The outline changed.');
	if (!same(before.resources, after.resources)) changes.push('The resources changed.');

	if (scenarioId) {
		const was = before.scenarios.find((s) => s.id === scenarioId);
		const is = after.scenarios.find((s) => s.id === scenarioId);
		const name = (is ?? was)?.name ?? 'chosen';
		if (was && !is) {
			changes.push(`The scenario ${name} was taken out of the lesson plan. It stays chosen.`);
		} else if (is && was && is.retired && !was.retired) {
			changes.push(`The scenario ${name} was retired. It stays chosen.`);
		} else if (is && was && !same({ ...was, retired: false }, { ...is, retired: false })) {
			changes.push(`The scenario ${name} changed.`);
		}
	}
	return changes;
}

/**
 * The plan's tasks as `TaskRows` draws them: in areas by the first part of
 * their number, in the plan's order, each area named and each task's Read
 * line taken from the catalogue. Without the catalogue the areas have no
 * names and the tasks no Read line.
 */
export function taskAreas(
	plan: Pick<Plan, 'tasks'>,
	catalogue: Pick<Catalogue, 'tasks' | 'sources'> | null
): TaskArea[] {
	const areas: TaskArea[] = [];
	for (const planTask of plan.tasks) {
		const number = planTask.task.number.split('.')[0];
		let area = areas.find((a) => a.number === number);
		if (!area) {
			const named = catalogue?.tasks.find((t) => t.number === number && t.parentId === null);
			area = { number, name: named?.name ?? null, rows: [] };
			areas.push(area);
		}
		const entry = catalogue?.tasks.find((t) => t.id === planTask.task.id);
		const citations: TaskCitation[] = (entry?.citations ?? []).map((c) => ({
			source: catalogue?.sources.find((s) => s.id === c.sourceId)?.name ?? null,
			text: c.place || (c.title ?? ''),
			url: c.url
		}));
		area.rows.push({
			kind: 'task',
			id: `task-${planTask.id}`,
			number: planTask.task.number,
			name: planTask.task.name,
			optional: !planTask.required,
			knowledge: planTask.statements.knowledge,
			skill: planTask.statements.skill,
			citations,
			teacherNotes: planTask.teacherNotes
		});
	}
	return areas;
}

/** An outline item as the page's `Checklist` takes it, its resources found. */
export type OutlineEntry = {
	id: string;
	label: string;
	body: string;
	teacherNote: string;
	resources: { id: string; title: string; url: string }[];
	items: OutlineEntry[];
};

/** The plan's outline for a `Checklist`, each item's resources looked up among the plan's. */
export function outlineEntries(plan: Pick<Plan, 'outline' | 'resources'>): OutlineEntry[] {
	const entry = (item: OutlineItem): OutlineEntry => ({
		id: item.id,
		label: item.title,
		body: item.body,
		teacherNote: item.teacherNote,
		resources: item.resources.flatMap((id) => {
			const found = plan.resources.find((r) => r.id === id);
			return found ? [{ id: found.id, title: found.title, url: found.url }] : [];
		}),
		items: item.items.map(entry)
	});
	return plan.outline.map(entry);
}
