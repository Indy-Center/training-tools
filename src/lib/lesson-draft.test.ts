import { describe, expect, it } from 'vitest';
import {
	eventsAt,
	outlineEntries,
	parseDraftContent,
	planAsStarted,
	planChanges,
	restoredContent,
	taskAreas
} from './lesson-draft';
import { fakeCatalogue, fakeEdition, fakeGradePoint, fakeLessonPlan } from '$lib/testing/cms';

const NONE = { marks: {}, reasons: {}, comments: {} };

describe('parseDraftContent', () => {
	it('keeps the ticked items and drops the unticked', () => {
		expect(parseDraftContent({ outline: { a: true, b: false } })).toEqual({
			outline: { a: true },
			grades: NONE
		});
	});

	it('takes a content with no outline and no grades as nothing done', () => {
		expect(parseDraftContent({})).toEqual({ outline: {}, grades: NONE });
	});

	it('keeps grades by the point’s place with its number and label, not observed, reasons and comments', () => {
		const grades = {
			marks: {
				t1: { position: 2, number: 2, label: 'Nearly' },
				t2: 'not-observed',
				t3: { position: 1, number: null, label: 'Not yet' }
			},
			reasons: { t1: 'situational-awareness' },
			comments: { t1: 'Lost the picture.', t2: '' }
		};
		expect(parseDraftContent({ outline: {}, grades })).toEqual({
			outline: {},
			grades: { ...grades, comments: { t1: 'Lost the picture.' } }
		});
	});

	it.each([
		['not an object', 'ticks'],
		['null', null],
		['an outline that is a list', { outline: ['a'] }],
		['a tick that is not true or false', { outline: { a: 'yes' } }],
		['an empty id', { outline: { '': true } }],
		[
			'more ticks than any outline has',
			{ outline: Object.fromEntries(Array.from({ length: 1001 }, (_, i) => [`i${i}`, true])) }
		],
		['grades that are a list', { grades: [] }],
		['a mark that is neither a point nor not observed', { grades: { marks: { t1: 'great' } } }],
		['a point with no place', { grades: { marks: { t1: { number: 2, label: 'Nearly' } } } }],
		[
			'a point whose place is not a whole number',
			{ grades: { marks: { t1: { position: 1.5, number: 2, label: 'Nearly' } } } }
		],
		['a reason not one of the four', { grades: { reasons: { t1: 'luck' } } }],
		['a comment that is not text', { grades: { comments: { t1: 5 } } }],
		['a comment far longer than any', { grades: { comments: { t1: 'x'.repeat(20_001) } } }]
	])('refuses %s', (_, value) => {
		expect(parseDraftContent(value)).toBeNull();
	});
});

describe('restoredContent', () => {
	const server = { revision: 3, content: { outline: { a: true as const }, grades: NONE } };

	it('restores a copy made from the latest revision that says something else', () => {
		expect(
			restoredContent({ revision: 3, content: { outline: { a: true, b: true } } }, server)
		).toEqual({ outline: { a: true, b: true }, grades: NONE });
	});

	it('restores a copy whose grades say something else', () => {
		const grades = { marks: { t1: 'not-observed' }, reasons: {}, comments: {} };
		expect(
			restoredContent({ revision: 3, content: { outline: { a: true }, grades } }, server)
		).toEqual({ outline: { a: true }, grades });
	});

	it('restores nothing when the copy’s grades say what the server has, in another order', () => {
		const one = { position: 1, number: 1, label: 'Not yet' };
		const grades = { marks: { t1: one, t2: 'not-observed' as const }, reasons: {}, comments: {} };
		const reordered = { comments: {}, reasons: {}, marks: { t2: 'not-observed', t1: one } };
		expect(
			restoredContent(
				{ revision: 3, content: { outline: { a: true }, grades: reordered } },
				{ revision: 3, content: { outline: { a: true }, grades } }
			)
		).toBeNull();
	});

	it('restores nothing when the copy says what the server has', () => {
		expect(
			restoredContent({ revision: 3, content: { outline: { a: true, b: false } } }, server)
		).toBeNull();
	});

	it('restores nothing from a copy an older revision made: a save from elsewhere overtook it', () => {
		expect(restoredContent({ revision: 2, content: { outline: { b: true } } }, server)).toBeNull();
	});

	it.each([null, 'junk', { revision: 3, content: { outline: { b: 'x' } } }])(
		'restores nothing from a copy that is not one (%j)',
		(copy) => {
			expect(restoredContent(copy, server)).toBeNull();
		}
	);
});

describe('eventsAt', () => {
	const scenario = {
		events: (['easy', 'medium', 'hard'] as const).map((difficulty) => ({
			id: difficulty,
			difficulty,
			callsign: '',
			aircraftType: '',
			description: ''
		}))
	};

	it('takes the difficulty and every easier one', () => {
		expect(eventsAt(scenario, 'medium').map((e) => e.id)).toEqual(['easy', 'medium']);
		expect(eventsAt(scenario, 'easy').map((e) => e.id)).toEqual(['easy']);
	});

	it('takes every event with no difficulty', () => {
		expect(eventsAt(scenario, null)).toHaveLength(3);
	});

	it('takes an event of no difficulty at every difficulty', () => {
		const unknown = {
			id: 'none',
			difficulty: null,
			callsign: '',
			aircraftType: '',
			description: ''
		};
		const events = { events: [unknown, ...scenario.events] };
		expect(eventsAt(events, 'easy').map((e) => e.id)).toEqual(['none', 'easy']);
	});
});

describe('taskAreas', () => {
	it('groups the tasks by area, named and cited from the catalogue', () => {
		const areas = taskAreas(fakeLessonPlan('X-GC-1'), fakeCatalogue());

		expect(areas).toHaveLength(1);
		expect(areas[0].number).toBe('1');
		expect(areas[0].name).toBe('Made-up clearances');
		expect(areas[0].rows).toEqual([
			{
				kind: 'task',
				id: 'task-plan-x-gc-1-t1',
				number: '1.1',
				name: 'Issue a made-up clearance',
				optional: false,
				knowledge: 'Knows the parts of a made-up clearance.',
				skill: 'Issues one without prompting.',
				citations: [],
				teacherNotes: 'Watch the readback.'
			},
			expect.objectContaining({ number: '1.2', optional: true })
		]);
	});

	it('gives a task its Read line from its catalogue entry', () => {
		const catalogue = fakeCatalogue();
		catalogue.tasks[1].citations = [
			{ sourceId: 'source-1', place: 'Chapter 4', title: null, url: 'https://docs.example.com/4' }
		];

		const [row] = taskAreas(fakeLessonPlan('X-GC-1'), catalogue)[0].rows;

		expect(row).toMatchObject({
			citations: [
				{ source: 'Made-up Manual', text: 'Chapter 4', url: 'https://docs.example.com/4' }
			]
		});
	});

	it('names no area without the catalogue, and a new area for each first number', () => {
		const plan = fakeLessonPlan('X-GC-1');
		plan.tasks[1] = { ...plan.tasks[1], task: { id: 'task-2-1', number: '2.1', name: 'Other' } };

		const areas = taskAreas(plan, null);

		expect(areas.map((a) => [a.number, a.name])).toEqual([
			['1', null],
			['2', null]
		]);
	});
});

describe('outlineEntries', () => {
	it('labels each item by its title and finds its resources', () => {
		const [entry] = outlineEntries(fakeLessonPlan('X-GC-1'));

		expect(entry).toMatchObject({
			id: 'plan-x-gc-1-o1',
			label: 'Brief',
			body: 'Talk through the airport.',
			teacherNote: 'Five minutes at most.',
			resources: [
				{ id: 'plan-x-gc-1-r1', title: 'Made-up chart', url: 'https://charts.example.com/xxx' }
			],
			items: [expect.objectContaining({ id: 'plan-x-gc-1-o1a', label: 'Runways', items: [] })]
		});
	});
});

describe('planChanges', () => {
	const edition = fakeEdition();
	const started = planAsStarted(edition, 'plan-x-gc-2')!;
	const scenario = 'plan-x-gc-2-s1';
	const now = (plan: ReturnType<typeof fakeLessonPlan> | null) => ({
		plan,
		defaultMinimum: edition.defaultMinimum
	});
	const plan = () => structuredClone(fakeEdition().modules[0].lessonPlans[1]);

	it('keeps the plan without its body', () => {
		expect(started.plan).not.toHaveProperty('body');
		expect(started.scale?.points).toHaveLength(4);
	});

	it('says nothing when nothing changed', () => {
		expect(planChanges(started, now(plan()), scenario)).toEqual([]);
	});

	it('says the plan is gone from the edition', () => {
		expect(planChanges(started, now(null), scenario)).toEqual([
			'This lesson plan is no longer in the course edition. It is shown as it was when the lesson started.'
		]);
	});

	it('says what changed, in the page’s order', () => {
		const edited = plan();
		edited.title = 'Renamed';
		edited.time = 90;
		edited.minimum = fakeGradePoint(3);
		edited.tasks[0] = { ...edited.tasks[0], teacherNotes: 'Watch closely.' };
		edited.tasks.splice(1, 1, {
			...edited.tasks[1],
			id: 'new-task',
			task: { id: 'task-1-3', number: '1.3', name: 'Cancel a made-up clearance' }
		});
		edited.outline[0] = { ...edited.outline[0], title: 'Briefing' };
		edited.resources = edited.resources.slice(0, 1);
		edited.scenarios[0] = { ...edited.scenarios[0], description: 'Busier now.' };

		expect(planChanges(started, now(edited), scenario)).toEqual([
			'It is now called X-GC-2 Renamed.',
			'Its planned time is now 1:30 (was 1:00).',
			'Its minimum grade is now 3 (was 2).',
			'Tasks added: 1.3 Cancel a made-up clearance.',
			'Tasks taken out: 1.2 Amend a made-up clearance.',
			'Tasks changed: 1.1 Issue a made-up clearance.',
			'The outline changed.',
			'The resources changed.',
			'The scenario A quiet morning changed.'
		]);
	});

	it('names a task added after Start and taken out again, from the last-seen copy', () => {
		const seenPlan = plan();
		seenPlan.tasks.push({
			...seenPlan.tasks[0],
			id: 'added-later',
			task: { id: 'task-1-3', number: '1.3', name: 'Cancel a made-up clearance' }
		});
		const seen = { ...started, plan: seenPlan };

		expect(planChanges(started, now(plan()), scenario, seen)).toEqual([
			'Tasks taken out: 1.3 Cancel a made-up clearance.'
		]);
		expect(planChanges(started, now(plan()), scenario)).toEqual([]);
	});

	it('names a task added after Start when the plan has left the edition, from the last-seen copy', () => {
		const seenPlan = plan();
		seenPlan.tasks.push({
			...seenPlan.tasks[0],
			id: 'added-later',
			task: { id: 'task-1-3', number: '1.3', name: 'Cancel a made-up clearance' }
		});
		const seen = { ...started, plan: seenPlan };

		expect(planChanges(started, now(null), scenario, seen)).toEqual([
			'This lesson plan is no longer in the course edition. It is shown as it was when the lesson started.',
			'Tasks added: 1.3 Cancel a made-up clearance.'
		]);
		expect(planChanges(started, now(null), scenario, started)).toEqual([
			'This lesson plan is no longer in the course edition. It is shown as it was when the lesson started.'
		]);
	});

	it('says a retired scenario stays chosen', () => {
		const edited = plan();
		edited.scenarios[0] = { ...edited.scenarios[0], retired: true };

		expect(planChanges(started, now(edited), scenario)).toEqual([
			'The scenario A quiet morning was retired. It stays chosen.'
		]);
	});

	it('says a scenario taken out of the plan stays chosen', () => {
		const edited = plan();
		edited.scenarios = [];

		expect(planChanges(started, now(edited), scenario)).toEqual([
			'The scenario A quiet morning was taken out of the lesson plan. It stays chosen.'
		]);
	});

	it('ignores scenarios the lesson did not choose', () => {
		const edited = plan();
		edited.scenarios[0] = { ...edited.scenarios[0], retired: true };

		expect(planChanges(started, now(edited), null)).toEqual([]);
	});
});
