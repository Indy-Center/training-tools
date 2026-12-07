import { describe, expect, it } from 'vitest';
import type { Grades } from './grading';
import type { FiledLesson } from './passing';
import { RESULT_LABELS } from './lesson-result';
import {
	becomes,
	changesKey,
	checkFinish,
	endedAroundLesson,
	gradesheetLines,
	nextOptions,
	onlyTheirTeacher,
	outlineTitles,
	parseDuration,
	positionChoices,
	type FinishFields,
	type FinishInput
} from './lesson-finish';

/** Finish's rules as plain functions. Every plan, task and position is made up. */

const statements = { knowledge: 'Knows it.', skill: 'Does it.' };
const TASKS = [
	{ id: 't1', number: '1.1', name: 'Taxi a made-up aircraft', required: true, statements },
	{ id: 't2', number: '1.2', name: 'Hold a made-up aircraft', required: true, statements },
	{ id: 't3', number: '1.3', name: 'Read a made-up strip', required: false, statements },
	{
		id: 't4',
		number: '1.4',
		name: 'Shown only',
		required: true,
		statements: { knowledge: '', skill: '' }
	}
];
const PLANS = [
	{ id: 'p1', isExam: false },
	{ id: 'p2', isExam: false },
	{ id: 'px', isExam: true }
];
const point = (position: number) => ({ position, number: position, label: `Point ${position}` });
const NOW = new Date('2026-11-20T18:00:00Z');
const START = '2026-11-20T16:00:00.000Z';

const FIELDS: FinishFields = {
	next: 'p2',
	start: START,
	duration: '1:00',
	position: 'XXX_GND',
	generalComments: 'A steady lesson.'
};
const GOOD: Grades = {
	marks: { t1: point(3), t2: point(4), t3: 'not-observed' },
	reasons: {},
	comments: {}
};

function input(over: Partial<FinishInput> = {}, fields: Partial<FinishFields> = {}): FinishInput {
	return {
		draftId: 'draft-1',
		draftStartedAt: new Date(START),
		plan: { id: 'p1', time: 60, tasks: TASKS },
		minimumPosition: 3,
		grades: GOOD,
		filed: [],
		passes: {},
		plans: PLANS,
		settled: [],
		positions: ['XXX_GND', 'ZID_GND'],
		now: NOW,
		...over,
		fields: { ...FIELDS, ...fields }
	};
}

/** An earlier lesson on p1 that met t1 and fell short on t2. */
const EARLIER: FiledLesson = {
	id: 'sheet-1',
	planId: 'p1',
	startedAt: new Date('2026-11-10T16:00:00Z'),
	minimumPosition: 3,
	lines: [
		{ taskId: 't1', required: true, mark: point(3) },
		{ taskId: 't2', required: true, mark: point(1) }
	]
};

describe('parseDuration', () => {
	it('reads hours and minutes', () => {
		expect(parseDuration('1:30')).toBe(90);
		expect(parseDuration(' 0:05 ')).toBe(5);
		expect(parseDuration('25:00')).toBe(1500);
	});

	it('reads nothing else', () => {
		for (const text of ['', '90', '1.5', '1:3', '1:75', 'an hour', '-1:00']) {
			expect(parseDuration(text)).toBeNull();
		}
	});
});

describe('positionChoices', () => {
	const position = (callsign: string, retired = false) => ({ callsign, retired });

	it('lists each facility and type once, without the middle part, then ZID_ with each type', () => {
		expect(
			positionChoices([
				position('XXX_GND'),
				position('XXX_1_GND'),
				position('XXX_TWR'),
				position('YYY_83_CTR')
			])
		).toEqual([
			'XXX_GND',
			'XXX_TWR',
			'YYY_CTR',
			'ZID_DEL',
			'ZID_GND',
			'ZID_TWR',
			'ZID_APP',
			'ZID_DEP',
			'ZID_CTR',
			'ZID_FSS'
		]);
	});

	it('leaves out retired positions and callsigns VATUSA would not take', () => {
		expect(
			positionChoices([position('XXX_GND', true), position('XXX_ATIS'), position('nonsense')])
		).toEqual(['ZID_DEL', 'ZID_GND', 'ZID_TWR', 'ZID_APP', 'ZID_DEP', 'ZID_CTR', 'ZID_FSS']);
	});

	it('lists a ZID_ position of the catalogue once', () => {
		const choices = positionChoices([position('ZID_CTR')]);
		expect(choices.filter((choice) => choice === 'ZID_CTR')).toHaveLength(1);
	});
});

describe('endedAroundLesson', () => {
	// A lesson from 15:00 to 16:10.
	const around = (ended: string) =>
		endedAroundLesson(
			new Date(ended),
			new Date('2026-11-20T15:00:00Z'),
			new Date('2026-11-20T16:10:00Z')
		);

	it('takes a session that ended during the lesson, or up to an hour either side', () => {
		expect(around('2026-11-20T15:40:00Z')).toBe(true);
		expect(around('2026-11-20T14:00:00Z')).toBe(true);
		expect(around('2026-11-20T17:10:00Z')).toBe(true);
	});

	it('leaves one that ended over an hour before its start', () => {
		expect(around('2026-11-20T13:59:59Z')).toBe(false);
	});

	it('leaves one that ended over an hour after its end', () => {
		expect(around('2026-11-20T17:10:01Z')).toBe(false);
	});
});

describe('checkFinish', () => {
	it('is ready with nothing to fix: passed, next preset to the following plan', () => {
		const check = checkFinish(input());
		expect(check.ok).toBe(true);
		expect(check.toFix).toEqual([]);
		expect(check.problems).toEqual({});
		expect(check.warning).toBeNull();
		expect(check.result).toBe('passed');
		expect(check.outstanding).toBe(0);
		expect(check.preset).toBe('p2');
		expect(check.startedAt).toEqual(new Date(START));
		expect(check.durationMinutes).toBe(60);
	});

	it('lists a required task with no mark, and never an optional one or one that takes no grade', () => {
		const check = checkFinish(
			input({ grades: { marks: { t1: point(3) }, reasons: {}, comments: {} } })
		);
		expect(check.ok).toBe(false);
		expect(check.toFix).toEqual([
			{
				taskId: 't2',
				label: '1.2 Hold a made-up aircraft',
				message: 'needs a grade, or not observed'
			}
		]);
	});

	it('takes not observed on a required task, which leaves the lesson incomplete', () => {
		const check = checkFinish(
			input({ grades: { marks: { t1: point(3), t2: 'not-observed' }, reasons: {}, comments: {} } })
		);
		expect(check.toFix).toEqual([]);
		expect(check.result).toBe('incomplete');
		// Finish's result line is headed by the result's label.
		expect(RESULT_LABELS[check.result]).toBe('Incomplete');
		expect(check.outstanding).toBe(1);
		expect(check.preset).toBe('p1');
	});

	it('does not pass with an optional task below the minimum, and offers the plan again', () => {
		const check = checkFinish(
			input({
				grades: {
					marks: { t1: point(3), t2: point(3), t3: point(2) },
					reasons: { t3: 'skill' },
					comments: { t3: 'Misread the made-up strip.' }
				}
			})
		);
		expect(check.ok).toBe(true);
		expect(check.result).toBe('not-passed');
		expect(check.allPassed).toBe(false);
		expect(check.preset).toBe('p1');
	});

	it('names the earlier lesson that met each task already met', () => {
		const check = checkFinish(input({ filed: [EARLIER], grades: { ...GOOD, marks: {} } }));
		expect(check.earlier.metBefore).toEqual(['t1']);
		expect(check.metBy).toEqual({ t1: 'sheet-1' });
	});

	it('on a repeat lists a blank required task only if it is not already met', () => {
		const check = checkFinish(input({ filed: [EARLIER], grades: { ...GOOD, marks: {} } }));
		expect(check.toFix.map((item) => item.taskId)).toEqual(['t2']);
	});

	it('counts an earlier lesson only when it started before the Start typed in', () => {
		const check = checkFinish(
			input(
				{ filed: [EARLIER], grades: { ...GOOD, marks: {} } },
				{ start: '2026-11-09T16:00:00.000Z' }
			)
		);
		expect(check.toFix.map((item) => item.taskId)).toEqual(['t1', 't2']);
	});

	it('lists a grade below the minimum with no reason or no comment', () => {
		const low = (reasons: Grades['reasons'], comments: Grades['comments']) =>
			checkFinish(input({ grades: { marks: { ...GOOD.marks, t2: point(2) }, reasons, comments } }))
				.toFix;
		expect(low({}, {})).toEqual([
			{
				taskId: 't2',
				label: '1.2 Hold a made-up aircraft',
				message: 'is below the minimum, so it needs a reason and a comment'
			}
		]);
		expect(low({ t2: 'skill' }, { t2: '  ' })[0].message).toBe(
			'is below the minimum, so it needs a comment'
		);
		expect(low({}, { t2: 'Crossed the hold line.' })[0].message).toBe(
			'is below the minimum, so it needs a reason'
		);
		expect(low({ t2: 'skill' }, { t2: 'Crossed the hold line.' })).toEqual([]);
	});

	it('lists a comment and a general comment with emoji', () => {
		const check = checkFinish(
			input(
				{ grades: { ...GOOD, comments: { t1: 'Well done 👍', t2: 'Café ✓ is fine' } } },
				{ generalComments: 'Great 🎉' }
			)
		);
		expect(check.toFix).toEqual([
			{
				taskId: 't1',
				label: '1.1 Taxi a made-up aircraft',
				message: "VATUSA can't keep emoji: take it out."
			},
			{
				field: 'generalComments',
				label: 'General comments',
				message: "VATUSA can't keep emoji: take it out."
			}
		]);
	});

	it('lists an empty position, and one that is not on the list', () => {
		const item = {
			field: 'position',
			label: 'Position',
			message: 'Pick the position the lesson was worked on.'
		};
		expect(checkFinish(input({}, { position: '' })).toFix).toEqual([item]);
		expect(checkFinish(input({}, { position: 'QQQ_GND' })).toFix).toEqual([item]);
	});

	it('lists an empty duration, keeping its own line; a wrong one is only on its line', () => {
		const empty = checkFinish(input({}, { duration: '' }));
		expect(empty.toFix).toEqual([
			{
				field: 'duration',
				label: 'Duration',
				message: 'Write it as hours and minutes, such as 1:30.'
			}
		]);
		expect(empty.problems.duration).toBeDefined();
		expect(checkFinish(input({}, { duration: 'ninety' })).toFix).toEqual([]);
	});

	it('refuses a start in the future, and one it cannot read', () => {
		expect(checkFinish(input({}, { start: '2026-11-20T18:01:00.000Z' })).problems).toEqual({
			start: "The start can't be in the future."
		});
		const unread = checkFinish(input({}, { start: 'yesterday' }));
		expect(unread.problems).toEqual({ start: 'Enter when the lesson started.' });
		expect(unread.ok).toBe(false);
		expect(checkFinish(input({}, { start: NOW.toISOString() })).problems).toEqual({});
	});

	it('refuses a duration it cannot read, of 0, and of 24 hours or more', () => {
		const duration = (text: string) => checkFinish(input({}, { duration: text })).problems;
		expect(duration('ninety')).toEqual({
			duration: 'Write it as hours and minutes, such as 1:30.'
		});
		expect(duration('')).toEqual({ duration: 'Write it as hours and minutes, such as 1:30.' });
		const range = { duration: 'A lesson lasts more than 0 minutes and under 24 hours.' };
		expect(duration('0:00')).toEqual(range);
		expect(duration('24:00')).toEqual(range);
		expect(duration('23:59')).toEqual({});
	});

	it('warns under half the plan’s time without stopping the filing', () => {
		const short = checkFinish(input({}, { duration: '0:29' }));
		expect(short.warning).toBe("That's under half of this plan's 1:00. File it if that's right.");
		expect(short.ok).toBe(true);
		expect(checkFinish(input({}, { duration: '0:30' })).warning).toBeNull();
		expect(
			checkFinish(input({ plan: { id: 'p1', time: null, tasks: TASKS } }, { duration: '0:01' }))
				.warning
		).toBeNull();
	});

	it('takes any plan that is not an exam as next, and no other', () => {
		expect(checkFinish(input({}, { next: 'p1' })).problems).toEqual({});
		for (const next of ['px', 'nowhere', '']) {
			expect(checkFinish(input({}, { next })).problems).toEqual({ next: 'Choose a lesson.' });
		}
	});

	it('takes no next only when there is none to preset', () => {
		// A pass on the last plan with every other settled: nothing is left.
		const done = checkFinish(
			input({ plan: { id: 'p2', time: 60, tasks: TASKS }, settled: ['p1'] }, { next: '' })
		);
		expect(done.preset).toBeNull();
		expect(done.problems).toEqual({});
		expect(done.ok).toBe(true);
	});

	it('presets the first outstanding plan for a plan no longer in the edition, and refuses a blank', () => {
		const left = { plan: { id: 'p9', time: 60, tasks: TASKS } };
		const gone = checkFinish(input(left, { next: '' }));
		expect(gone.preset).toBe('p1');
		expect(gone.problems).toEqual({ next: 'Choose a lesson.' });
		expect(gone.ok).toBe(false);
		expect(checkFinish(input(left, { next: 'p2' })).ok).toBe(true);
		const rest = checkFinish(input({ ...left, settled: ['p1'] }, { next: '' }));
		expect(rest.preset).toBe('p2');
	});

	it('is neutral on a repeat that falls short of a plan already passed', () => {
		const passed: FiledLesson = {
			...EARLIER,
			lines: [
				{ taskId: 't1', required: true, mark: point(3) },
				{ taskId: 't2', required: true, mark: point(3) }
			]
		};
		const check = checkFinish(
			input({
				filed: [passed],
				passes: { p1: passed.id },
				settled: ['p1'],
				grades: {
					marks: { t2: point(1) },
					reasons: { t2: 'skill' },
					comments: { t2: 'Crossed the hold line.' }
				}
			})
		);
		expect(check.result).toBe('neutral');
		expect(check.preset).toBe('p1');
		expect(check.ok).toBe(true);
	});

	describe('with a start typed in before a lesson already filed', () => {
		const LATER_START = new Date('2026-11-18T16:00:00Z');
		const BEFORE_IT = '2026-11-12T16:00:00.000Z';
		/** A lesson on p1 filed already, started on the 18th. */
		const later = (t1: number, t2: number | 'not-observed'): FiledLesson => ({
			id: 'sheet-2',
			planId: 'p1',
			startedAt: LATER_START,
			minimumPosition: 3,
			lines: [
				{ taskId: 't1', required: true, mark: point(t1) },
				{ taskId: 't2', required: true, mark: t2 === 'not-observed' ? t2 : point(t2) }
			]
		});
		const stored = (result: 'passed' | 'not-passed' | 'incomplete') => [
			{ id: 'sheet-2', planCode: 'X-MADE-1', result }
		];
		/** t1 below the minimum and t2 met: not passed, whatever came before. */
		const SHORT: Grades = {
			marks: { t1: point(1), t2: point(3) },
			reasons: { t1: 'knowledge' },
			comments: { t1: 'Forgot the route.' }
		};

		it('names a not-passed lesson that becomes a neutral repeat once this one passes before it', () => {
			const check = checkFinish(
				input({ filed: [later(3, 1)], stored: stored('not-passed') }, { start: BEFORE_IT })
			);
			expect(check.result).toBe('passed');
			expect(check.changes).toEqual([
				{
					id: 'sheet-2',
					planCode: 'X-MADE-1',
					startedAt: LATER_START,
					from: 'not-passed',
					to: 'neutral'
				}
			]);
			expect(becomes(check.changes[0])).toBe('Not passed becomes already passed');
			expect(changesKey(check.changes)).toBe('sheet-2:neutral');
			// Nothing stops the filing: the start is never refused.
			expect(check.ok).toBe(true);
			expect(check.problems).toEqual({});
		});

		it('works out next from the plan a lesson already filed now passes, though this one falls short', () => {
			const check = checkFinish(
				input(
					{ filed: [later(3, 'not-observed')], stored: stored('incomplete'), grades: SHORT },
					{ start: BEFORE_IT, next: '' }
				)
			);
			expect(check.result).toBe('not-passed');
			expect(check.changes).toMatchObject([{ id: 'sheet-2', from: 'incomplete', to: 'passed' }]);
			expect(becomes(check.changes[0])).toBe('Incomplete becomes passed');
			expect(check.planPassed).toBe(true);
			expect(check.allPassed).toBe(false);
			expect(check.preset).toBe('p2');
		});

		it('offers the ending once the last plan is passed by the lesson already filed, and presets it', () => {
			const check = checkFinish(
				input(
					{
						plan: { id: 'p2', time: 60, tasks: TASKS },
						filed: [{ ...later(3, 'not-observed'), planId: 'p2' }],
						stored: stored('incomplete'),
						passes: { p1: 'sheet-0' },
						settled: ['p1'],
						endings: ['rating-exam'],
						grades: SHORT
					},
					{ start: BEFORE_IT, next: 'end:rating-exam' }
				)
			);
			expect(check.result).toBe('not-passed');
			expect(check.allPassed).toBe(true);
			expect(check.endings).toEqual(['rating-exam']);
			expect(check.preset).toBe('end:rating-exam');
			expect(check.ending).toBe('rating-exam');
			expect(check.ok).toBe(true);
		});

		it('names nothing when no other lesson’s result changes', () => {
			const passed = checkFinish(
				input(
					{ filed: [later(3, 3)], stored: stored('passed'), passes: { p1: 'sheet-2' } },
					{ start: BEFORE_IT }
				)
			);
			expect(passed.result).toBe('passed');
			expect(passed.changes).toEqual([]);
			expect(changesKey(passed.changes)).toBe('');

			// This one falls short too: the later lesson stays not passed.
			const short = checkFinish(
				input(
					{ filed: [later(3, 1)], stored: stored('not-passed'), grades: SHORT },
					{ start: BEFORE_IT }
				)
			);
			expect(short.changes).toEqual([]);
			expect(short.planPassed).toBe(false);
			expect(short.preset).toBe('p1');
		});

		it('names nothing for a start after the lessons already filed', () => {
			const check = checkFinish(input({ filed: [later(3, 1)], stored: stored('not-passed') }));
			expect(check.result).toBe('passed');
			expect(check.changes).toEqual([]);
		});
	});

	describe('ending the course', () => {
		/** A pass on p2, the last plan, with p1 settled: everything is passed. */
		const last = (over: Partial<FinishInput> = {}, fields: Partial<FinishFields> = {}) =>
			checkFinish(
				input(
					{ plan: { id: 'p2', time: 60, tasks: TASKS }, settled: ['p1'], ...over },
					{ next: '', ...fields }
				)
			);

		it('offers the assigned teacher the course’s ending once this lesson passes the last plan, and presets it', () => {
			const check = last({ endings: ['rating-exam'] }, { next: 'end:rating-exam' });
			expect(check.allPassed).toBe(true);
			expect(check.endings).toEqual(['rating-exam']);
			expect(check.preset).toBe('end:rating-exam');
			expect(check.ending).toBe('rating-exam');
			expect(check.problems).toEqual({});
			expect(check.ok).toBe(true);

			const none = last({ endings: ['certification-update'] }, { next: 'end:training-complete' });
			expect(none.preset).toBe('end:training-complete');
			expect(none.ending).toBe('certification-update');
			expect(none.ok).toBe(true);
		});

		it('offers both and presets neither on a course whose exam is optional', () => {
			const check = last({ endings: ['rating-exam', 'certification-update'] });
			expect(check.endings).toEqual(['rating-exam', 'certification-update']);
			expect(check.preset).toBeNull();
			expect(check.ending).toBeNull();
		});

		it('offers nothing while a plan is still to pass, and refuses an ending sent', () => {
			const check = last({ endings: ['rating-exam'], settled: [] }, { next: 'end:rating-exam' });
			expect(check.allPassed).toBe(false);
			expect(check.endings).toEqual([]);
			expect(check.preset).toBe('p1');
			expect(check.ending).toBeNull();
			expect(check.problems).toEqual({ next: 'Choose a lesson.' });
		});

		it('offers nothing to a cover, though everything is passed, and refuses an ending sent', () => {
			const check = last({ endings: [] }, { next: 'end:rating-exam' });
			expect(check.allPassed).toBe(true);
			expect(check.endings).toEqual([]);
			expect(check.preset).toBeNull();
			expect(check.problems).toEqual({ next: 'Choose a lesson.' });
		});

		it('offers it, without presetting it, on a lesson that passes nothing new', () => {
			const passed: FiledLesson = {
				...EARLIER,
				planId: 'p2',
				lines: [
					{ taskId: 't1', required: true, mark: point(3) },
					{ taskId: 't2', required: true, mark: point(3) }
				]
			};
			const check = last(
				{
					endings: ['rating-exam'],
					filed: [passed],
					passes: { p2: passed.id },
					settled: ['p1', 'p2'],
					grades: {
						marks: { t2: point(1) },
						reasons: { t2: 'skill' },
						comments: { t2: 'Crossed the hold line.' }
					}
				},
				{ next: 'end:rating-exam' }
			);
			expect(check.result).toBe('neutral');
			expect(check.endings).toEqual(['rating-exam']);
			expect(check.preset).toBe('p2');
			expect(check.ending).toBe('rating-exam');
			expect(check.ok).toBe(true);
		});
	});
});

describe('nextOptions', () => {
	const plans = [
		{ id: 'p1', code: 'X-1', title: 'First made-up plan', isExam: false },
		{ id: 'p2', code: 'X-2', title: 'Second made-up plan', isExam: false },
		{ id: 'px', code: 'X-X', title: 'Made-up exam', isExam: true }
	];

	it('lists the plans then the endings, with plain labels and none marked', () => {
		const options = nextOptions(plans, ['rating-exam', 'certification-update']);
		expect(options).toEqual([
			{ value: 'p1', label: 'X-1 First made-up plan' },
			{ value: 'p2', label: 'X-2 Second made-up plan' },
			{ value: 'end:rating-exam', label: 'Recommend for the rating exam' },
			{ value: 'end:training-complete', label: 'Training complete' }
		]);
		for (const option of options) expect(option.label).not.toContain('(suggested)');
	});

	it('still has the preset among the options, a plan or an ending', () => {
		const planCheck = checkFinish(input());
		expect(nextOptions(plans, planCheck.endings).map((o) => o.value)).toContain(planCheck.preset);

		const last = checkFinish(
			input(
				{
					endings: ['rating-exam'],
					plans: [{ id: 'p1', isExam: false }],
					grades: GOOD
				},
				{ next: 'end:rating-exam' }
			)
		);
		expect(last.preset).toBe('end:rating-exam');
		expect(nextOptions(plans, last.endings).map((o) => o.value)).toContain(last.preset);
	});
});

describe('onlyTheirTeacher', () => {
	it('names who can end the course, as the course ends', () => {
		expect(onlyTheirTeacher('Sam Teacher', ['rating-exam'])).toBe(
			'Every lesson plan is passed. Only Sam Teacher can recommend them for the rating exam.'
		);
		expect(onlyTheirTeacher('Sam Teacher', ['certification-update'])).toBe(
			'Every lesson plan is passed. Only Sam Teacher can mark their training complete.'
		);
		expect(onlyTheirTeacher('Sam Teacher', ['rating-exam', 'certification-update'])).toBe(
			'Every lesson plan is passed. Only Sam Teacher can end their training.'
		);
	});
});

describe('gradesheetLines', () => {
	it('copies each graded task with its mark, a reason only below the minimum, and its comment', () => {
		const lines = gradesheetLines(
			TASKS,
			{
				marks: { t1: point(2), t2: point(3), t3: point(4) },
				reasons: { t1: 'knowledge', t2: 'skill' },
				comments: { t1: 'Mixed up the route.' }
			},
			{ repeat: false, metBefore: [] },
			3,
			{}
		);
		expect(lines).toEqual([
			{
				taskId: 't1',
				number: '1.1',
				name: 'Taxi a made-up aircraft',
				required: true,
				mark: point(2),
				reason: 'knowledge',
				comment: 'Mixed up the route.'
			},
			{
				taskId: 't2',
				number: '1.2',
				name: 'Hold a made-up aircraft',
				required: true,
				mark: point(3),
				reason: null,
				comment: ''
			},
			{
				taskId: 't3',
				number: '1.3',
				name: 'Read a made-up strip',
				required: false,
				mark: point(4),
				reason: null,
				comment: ''
			}
		]);
	});

	it('saves a blank optional task as not observed', () => {
		const lines = gradesheetLines(
			TASKS,
			{ marks: { t1: point(3), t2: point(3) }, reasons: {}, comments: {} },
			{ repeat: false, metBefore: [] },
			3,
			{}
		);
		expect(lines.map((line) => [line.taskId, line.mark])).toEqual([
			['t1', point(3)],
			['t2', point(3)],
			['t3', 'not-observed']
		]);
	});

	it('on a repeat keeps a blank required task already met as a hidden line, and leaves out an optional one', () => {
		const lines = gradesheetLines(
			TASKS,
			{ marks: { t2: point(3) }, reasons: {}, comments: { t1: 'Not kept.' } },
			{ repeat: true, metBefore: ['t1', 't3'] },
			3,
			{ t1: 'sheet-1', t3: 'sheet-1' }
		);
		expect(lines).toEqual([
			{
				taskId: 't1',
				number: '1.1',
				name: 'Taxi a made-up aircraft',
				required: true,
				mark: null,
				metBy: 'sheet-1'
			},
			{
				taskId: 't2',
				number: '1.2',
				name: 'Hold a made-up aircraft',
				required: true,
				mark: point(3),
				reason: null,
				comment: ''
			}
		]);
	});

	it('on a repeat grades a task already met as any other when it has a mark', () => {
		const lines = gradesheetLines(
			TASKS,
			{ marks: { t1: point(4), t2: point(3) }, reasons: {}, comments: {} },
			{ repeat: true, metBefore: ['t1'] },
			3,
			{ t1: 'sheet-1' }
		);
		expect(lines.map((line) => [line.taskId, line.mark])).toEqual([
			['t1', point(4)],
			['t2', point(3)],
			['t3', 'not-observed']
		]);
	});
});

describe('outlineTitles', () => {
	it('keeps the titles, nested, and nothing else', () => {
		const outline = [
			{ title: 'Brief', body: 'Talk.', items: [{ title: 'Runways', body: '', items: [] }] }
		];
		expect(outlineTitles(outline)).toEqual([
			{ title: 'Brief', items: [{ title: 'Runways', items: [] }] }
		]);
	});
});
