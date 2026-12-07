import { describe, expect, it } from 'vitest';
import { fakeEdition, fakeLessonPlan } from '$lib/testing/cms';
import {
	checkSetup,
	locationsOf,
	nextLessonPlan,
	setupNote,
	setupPlans,
	type SetupPlan
} from './lesson-setup';

/** An edition of four plans, the third an exam: X-GC-1, X-GC-2, X-GC-EX, X-GC-3. */
function plans(): SetupPlan[] {
	return setupPlans(
		fakeEdition({
			modules: [
				{
					id: 'module-1',
					title: 'First',
					description: '',
					lessonPlans: [
						fakeLessonPlan('X-GC-1', { locations: ['classroom'] }),
						fakeLessonPlan('X-GC-2', { locations: ['live', 'sweatbox'] })
					]
				},
				{
					id: 'module-2',
					title: 'Second',
					description: '',
					lessonPlans: [
						fakeLessonPlan('X-GC-EX', { isExam: true }),
						fakeLessonPlan('X-GC-3', {
							locations: [],
							scenarios: [
								scenario('s-busy', ['easy', 'hard']),
								scenario('s-old', ['easy'], true),
								scenario('s-calm', [])
							]
						})
					]
				}
			]
		})
	);
}

function scenario(id: string, difficulties: ('easy' | 'medium' | 'hard')[], retired = false) {
	return {
		id,
		name: `Scenario ${id}`,
		airport: 'KXXX',
		studentPosition: 'pos-xxx-gnd',
		teacherPosition: 'pos-xxx-twr',
		description: 'Made up.',
		events: difficulties.map((difficulty, i) => ({
			id: `${id}-e${i}`,
			difficulty,
			callsign: `XXX${i}`,
			aircraftType: 'B738',
			description: 'Made up.'
		})),
		atctrainer: '',
		retired
	};
}

const plan = (code: string) => plans().find((p) => p.code === code)!;

describe('setupPlans', () => {
	it('lists every plan of the edition in module order, exams included', () => {
		expect(plans().map((p) => [p.code, p.isExam])).toEqual([
			['X-GC-1', false],
			['X-GC-2', false],
			['X-GC-EX', true],
			['X-GC-3', false]
		]);
	});

	it('offers no retired scenario', () => {
		expect(plan('X-GC-3').scenarios.map((s) => s.id)).toEqual(['s-busy', 's-calm']);
	});

	it("takes the plan's own minimum, or the edition's default", () => {
		const edition = fakeEdition();
		const [first, second] = setupPlans(edition);
		expect(first.minimum).toBe('3');
		expect(second.minimum).toBe('2');
	});
});

describe('nextLessonPlan', () => {
	it('is the first plan that is not an exam, passed or credited', () => {
		expect(nextLessonPlan(plans(), new Set())?.code).toBe('X-GC-1');
		expect(nextLessonPlan(plans(), new Set(['plan-x-gc-1', 'plan-x-gc-2']))?.code).toBe('X-GC-3');
	});

	it('is none when every plan is passed or credited', () => {
		const all = new Set(plans().map((p) => p.id));
		expect(nextLessonPlan(plans(), all)).toBeNull();
	});
});

describe('setupNote', () => {
	const next = plan('X-GC-2');
	const note = (
		code: string,
		status: 'in-training' | 'rating-exam',
		repeat: { outstanding: number } | null = null
	) => setupNote(plan(code), { next, status, repeat }, plans());

	it('says nothing for their next lesson', () => {
		expect(note('X-GC-2', 'in-training')).toBeNull();
	});

	it('says a lesson is ahead of or earlier than their next', () => {
		expect(note('X-GC-3', 'in-training')).toBe('Ahead of their next lesson, X-GC-2.');
		expect(note('X-GC-1', 'in-training')).toBe('Earlier than their next lesson, X-GC-2.');
	});

	it('says a lesson at Rating Exam is practice', () => {
		expect(note('X-GC-2', 'rating-exam')).toBe('Practice: they are waiting for a rating exam.');
	});

	it('says a repeat, with its outstanding items, before anything else', () => {
		expect(note('X-GC-2', 'rating-exam', { outstanding: 0 })).toBe('Repeat: already passed.');
		expect(note('X-GC-2', 'rating-exam', { outstanding: 1 })).toBe('Repeat: 1 outstanding item.');
		expect(note('X-GC-3', 'in-training', { outstanding: 3 })).toBe('Repeat: 3 outstanding items.');
	});
});

describe('locationsOf', () => {
	it("offers the plan's locations, sweatbox first", () => {
		expect(locationsOf(plan('X-GC-2'))).toEqual(['sweatbox', 'live']);
		expect(locationsOf(plan('X-GC-1'))).toEqual(['classroom']);
	});

	it('offers all three when the plan names none', () => {
		expect(locationsOf(plan('X-GC-3'))).toEqual(['sweatbox', 'live', 'classroom']);
	});
});

describe('a scenario’s difficulties', () => {
	it("are its events' difficulties, easiest first", () => {
		expect(plan('X-GC-3').scenarios[0].difficulties).toEqual(['easy', 'hard']);
		expect(plan('X-GC-3').scenarios[1].difficulties).toEqual([]);
	});
});

describe('checkSetup', () => {
	const form = (fields: Record<string, string>) => {
		const data = new FormData();
		for (const [key, value] of Object.entries(fields)) data.set(key, value);
		return data;
	};

	it('takes a classroom lesson with no scenario', () => {
		expect(checkSetup(form({ plan: 'plan-x-gc-1' }), plans())).toEqual({
			ok: true,
			setup: { planId: 'plan-x-gc-1', location: 'classroom', scenarioId: null, difficulty: null }
		});
	});

	it('asks where only when the plan has several places', () => {
		expect(checkSetup(form({ plan: 'plan-x-gc-2' }), plans())).toEqual({
			ok: false,
			problems: { location: 'Choose where.' }
		});
	});

	it('asks for a scenario in the sweatbox, and a difficulty when it has several', () => {
		const sweatbox = { plan: 'plan-x-gc-3', location: 'sweatbox' };
		expect(checkSetup(form(sweatbox), plans())).toEqual({
			ok: false,
			problems: { scenario: 'Choose a scenario.' }
		});
		expect(checkSetup(form({ ...sweatbox, scenario: 's-busy' }), plans())).toEqual({
			ok: false,
			problems: { difficulty: 'Choose a difficulty.' }
		});
		expect(
			checkSetup(form({ ...sweatbox, scenario: 's-busy', difficulty: 'hard' }), plans())
		).toEqual({
			ok: true,
			setup: {
				planId: 'plan-x-gc-3',
				location: 'sweatbox',
				scenarioId: 's-busy',
				difficulty: 'hard'
			}
		});
	});

	it('takes the one difficulty, or none, without asking', () => {
		const calm = { plan: 'plan-x-gc-3', location: 'sweatbox', scenario: 's-calm' };
		expect(checkSetup(form(calm), plans())).toMatchObject({
			ok: true,
			setup: { scenarioId: 's-calm', difficulty: null }
		});
		const one = setupPlans(
			fakeEdition({
				modules: [
					{
						id: 'm',
						title: 'M',
						description: '',
						lessonPlans: [
							fakeLessonPlan('X-GC-9', { scenarios: [scenario('s-one', ['medium', 'medium'])] })
						]
					}
				]
			})
		);
		expect(
			checkSetup(form({ plan: 'plan-x-gc-9', location: 'sweatbox', scenario: 's-one' }), one)
		).toMatchObject({ ok: true, setup: { difficulty: 'medium' } });
	});

	it('takes no scenario away from the sweatbox', () => {
		expect(
			checkSetup(form({ plan: 'plan-x-gc-3', location: 'live', scenario: 's-busy' }), plans())
		).toMatchObject({ ok: true, setup: { location: 'live', scenarioId: null, difficulty: null } });
	});

	it('refuses an exam, a retired scenario, and anything the plan does not offer', () => {
		expect(checkSetup(form({ plan: 'plan-x-gc-ex' }), plans())).toEqual({
			ok: false,
			problems: { plan: 'Choose a lesson.' }
		});
		expect(checkSetup(form({ plan: 'nope' }), plans())).toEqual({
			ok: false,
			problems: { plan: 'Choose a lesson.' }
		});
		expect(checkSetup(form({ plan: 'plan-x-gc-1', location: 'live' }), plans())).toEqual({
			ok: false,
			problems: { location: 'Choose where.' }
		});
		expect(
			checkSetup(form({ plan: 'plan-x-gc-3', location: 'sweatbox', scenario: 's-old' }), plans())
		).toEqual({ ok: false, problems: { scenario: 'Choose a scenario.' } });
		expect(
			checkSetup(
				form({
					plan: 'plan-x-gc-3',
					location: 'sweatbox',
					scenario: 's-busy',
					difficulty: 'medium'
				}),
				plans()
			)
		).toEqual({ ok: false, problems: { difficulty: 'Choose a difficulty.' } });
	});
});
