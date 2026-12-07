import { describe, expect, it } from 'vitest';
import { STAFF_ACTIONS, type StaffOffers } from '$lib/staff-actions';
import { rowActions, type RowFacts } from './row-actions';

/** Every action offered, then the ones a test turns off. */
function offers(off: Partial<StaffOffers> = {}): StaffOffers {
	return {
		...(Object.fromEntries(STAFF_ACTIONS.map((action) => [action, true])) as StaffOffers),
		...off
	};
}

const NONE = offers(
	Object.fromEntries(STAFF_ACTIONS.map((action) => [action, false])) as StaffOffers
);

const TEACHER = {
	cid: '9100001',
	label: 'Avery Example',
	slots: { used: 0, total: 2, available: 2 }
};

function row(facts: Partial<RowFacts> = {}): RowFacts {
	return {
		offers: offers({ changeTeacher: false }),
		gate: { open: true },
		teachers: [TEACHER],
		exam: null,
		vatusaAssignedOn: null,
		vatusaCompletedOn: null,
		mayKeepInLine: false,
		keptInLineBy: null,
		choices: [],
		place: null,
		...facts
	};
}

describe('rowActions', () => {
	it('gives a teacher on the waitlist, picked in the row', () => {
		expect(rowActions(row()).teacher).toEqual({ kind: 'assign' });
	});

	it('says why no teacher can be given yet, while the VATUSA course is owed', () => {
		expect(rowActions(row({ gate: { open: false, reason: 'not-assigned' } })).teacher).toEqual({
			kind: 'waiting',
			words: 'After the VATUSA course'
		});
		expect(rowActions(row({ gate: { open: false, reason: 'not-completed' } })).teacher).toEqual({
			kind: 'waiting',
			words: 'Once the VATUSA course is passed'
		});
	});

	it('says so when no active teacher may teach the course', () => {
		expect(rowActions(row({ teachers: [] })).teacher).toEqual({
			kind: 'waiting',
			words: 'No active teacher is qualified for this course'
		});
	});

	it('changes the teacher past the waitlist', () => {
		const past = row({ offers: offers({ assignTeacher: false }) });
		expect(rowActions(past).teacher).toEqual({ kind: 'change' });
	});

	it('offers no teacher step the stage does not offer', () => {
		expect(rowActions(row({ offers: NONE })).teacher).toBeNull();
	});

	it('lists the menu in its order, each only where offered and where it applies', () => {
		const inTraining = row({
			offers: offers({ assignTeacher: false, changeCourse: false }),
			keptInLineBy: 'Training admin',
			choices: [{ id: 'p2', code: 'X2', title: 'Ground' }]
		});
		expect(rowActions(inTraining).menu).toEqual([
			'stopKeepingInLine',
			'changeNextLesson',
			'editAvailability',
			'withdrawStudent',
			'removeStudent'
		]);
		expect(rowActions(row({ mayKeepInLine: true })).menu[0]).toBe('keepInLine');
	});

	it('lists Change course after keeping in line, where the stage offers it', () => {
		expect(rowActions(row({ mayKeepInLine: true })).menu).toEqual([
			'keepInLine',
			'changeCourse',
			'editAvailability',
			'withdrawStudent',
			'removeStudent'
		]);
		expect(rowActions(row({ offers: offers({ changeCourse: false }) })).menu).not.toContain(
			'changeCourse'
		);
	});

	it('leaves Change next lesson out with nothing to choose, or where it is not offered', () => {
		expect(rowActions(row()).menu).not.toContain('changeNextLesson');
		const offeredNot = row({
			offers: offers({ changeNextLesson: false }),
			choices: [{ id: 'p2', code: 'X2', title: 'Ground' }]
		});
		expect(rowActions(offeredNot).menu).not.toContain('changeNextLesson');
	});

	it('lists Place after Change next lesson, only where it is offered and its plans were read', () => {
		const place = {
			choices: [{ id: 'p2', code: 'X2', title: 'Ground' }],
			revision: 0,
			placedCode: null
		};
		const both = rowActions(row({ place, choices: place.choices })).menu;
		expect(both.indexOf('place')).toBe(both.indexOf('changeNextLesson') + 1);
		expect(rowActions(row()).menu).not.toContain('place');
		expect(rowActions(row({ place, offers: offers({ place: false }) })).menu).not.toContain(
			'place'
		);
	});

	it('offers nothing at all when the stage offers nothing, as at Audit', () => {
		const audit = row({
			offers: NONE,
			keptInLineBy: 'Training admin',
			exam: 'S2',
			choices: [{ id: 'p2', code: 'X2', title: 'Ground' }]
		});
		expect(rowActions(audit)).toEqual({ teacher: null, menu: [], vatusa: null });
	});

	it('offers the VATUSA course step that is next, where offered', () => {
		expect(rowActions(row()).vatusa).toBeNull();
		expect(rowActions(row({ exam: 'S2' })).vatusa).toBe('assignVatusa');
		expect(rowActions(row({ exam: 'S2', vatusaAssignedOn: '2026-11-02' })).vatusa).toBe(
			'completeVatusa'
		);
		expect(
			rowActions(
				row({ exam: 'S2', vatusaAssignedOn: '2026-11-02', vatusaCompletedOn: '2026-11-09' })
			).vatusa
		).toBeNull();
		expect(
			rowActions(row({ exam: 'S2', offers: offers({ assignVatusa: false }) })).vatusa
		).toBeNull();
	});
});
