import { describe, expect, it } from 'vitest';
import type { GradesheetLine } from '$lib/db/schema/gradesheets';
import type { GradeMark } from '$lib/grading';
import {
	gradesheetLink,
	gradesheetNotes,
	gradesheetRecord,
	notesBytes,
	notesTooLongBy,
	tooLongMessage,
	vatusaProgress,
	type RecordSheet
} from './gradesheet-ctrs';

const scaleOf = (...numbers: (number | null)[]) =>
	numbers.map((number, i) => ({
		position: i + 1,
		number,
		label: `Made-up ${i + 1}`,
		description: ''
	}));
const mark = (number: number | null): GradeMark => ({ position: 1, number, label: 'Made-up' });
const marks = (...given: (number | null | 'not-observed')[]) =>
	given.map((m) => ({ mark: m === 'not-observed' ? m : mark(m) }));

const line = (overrides: Partial<GradesheetLine> = {}): GradesheetLine => ({
	taskId: 'made-up-t1',
	number: '1.1',
	name: 'Taxi a made-up aircraft',
	required: true,
	mark: { position: 3, number: 3, label: 'Steady' },
	reason: null,
	comment: '',
	...overrides
});

const sheet = (overrides: Partial<RecordSheet> = {}): RecordSheet => ({
	id: 'made-up-sheet',
	cid: '1000611',
	teacherCid: '1000612',
	planCode: 'X-GC-1',
	planTitle: 'Made-up lesson',
	result: 'passed',
	scenarioName: null,
	difficulty: null,
	generalComments: '',
	outline: [],
	lines: [],
	nextPlanCode: null,
	nextPlanTitle: null,
	startedAt: new Date('2026-11-20T15:04:59Z'),
	durationMinutes: 65,
	position: 'XXX_GND',
	location: 'sweatbox',
	scale: scaleOf(1, 2, 3, 4),
	endsCourse: null,
	...overrides
});

const LINK = 'https://training.flyindycenter.com/gradesheets/made-up-sheet';
const LINK_PART = `<p><a href="${LINK}">${LINK}</a></p>`;

describe('vatusaProgress', () => {
	it('is the grade itself on a scale numbered 1 to 5', () => {
		const scale = scaleOf(1, 2, 3, 4, 5);

		expect([1, 2, 3, 4, 5].map((n) => vatusaProgress(marks(n), scale))).toEqual([1, 2, 3, 4, 5]);
	});

	it('gives the scale’s lowest number 1 and its highest 5, wherever they are', () => {
		const scale = scaleOf(0, 1, 2, 3);

		expect(vatusaProgress(marks(0, 0), scale)).toBe(1);
		expect(vatusaProgress(marks(3, 3), scale)).toBe(5);
		expect(vatusaProgress(marks(1), scale)).toBe(2); // 2.33
		expect(vatusaProgress(marks(2), scale)).toBe(4); // 3.67
	});

	it('takes the mean of the graded tasks', () => {
		// (1 + 2 + 2) / 3 = 1.67
		expect(vatusaProgress(marks(1, 2, 2), scaleOf(1, 2, 3, 4, 5))).toBe(2);
	});

	it('rounds a half up', () => {
		const scale = scaleOf(1, 2, 3, 4, 5);

		expect(vatusaProgress(marks(1, 2), scale)).toBe(2); // 1.5
		expect(vatusaProgress(marks(4, 5), scale)).toBe(5); // 4.5
		expect(vatusaProgress(marks(2, 3), scale)).toBe(3); // 2.5
		// On 1 to 9, a mean of 2 stretches to exactly 1.5.
		expect(vatusaProgress(marks(2), scaleOf(1, 9))).toBe(2);
		// Just under a half stays down: a mean of 1.3 on 1 to 5.
		expect(vatusaProgress(marks(1, 1, 1, 1, 1, 1, 1, 2, 2, 2), scale)).toBe(1);
	});

	it('rounds a half up when thirds are in the mean', () => {
		// A mean of 5/3 on 1 to 4 stretches to 1 + 4·(2/3)/3 = 1.89.
		expect(vatusaProgress(marks(1, 2, 2), scaleOf(1, 4))).toBe(2);
		// A mean of 11/8 on 1 to 5 is 1.375; of 12/8, exactly 1.5.
		expect(vatusaProgress(marks(1, 1, 1, 1, 1, 2, 2, 2), scaleOf(1, 5))).toBe(1);
		expect(vatusaProgress(marks(1, 1, 1, 1, 2, 2, 2, 2), scaleOf(1, 5))).toBe(2);
	});

	it('leaves not observed out of the mean', () => {
		const scale = scaleOf(1, 2, 3, 4, 5);

		expect(vatusaProgress(marks(4, 'not-observed', 'not-observed'), scale)).toBe(4);
	});

	it('is left out when every task was not observed, or there are none', () => {
		const scale = scaleOf(1, 2, 3, 4, 5);

		expect(vatusaProgress(marks('not-observed', 'not-observed'), scale)).toBeNull();
		expect(vatusaProgress([], scale)).toBeNull();
	});

	it('leaves a grade with no number out of the mean, and is left out with none numbered', () => {
		const scale = scaleOf(null, 1, 2, 3);

		expect(vatusaProgress(marks(null, 3), scale)).toBe(5);
		expect(vatusaProgress(marks(null), scale)).toBeNull();
	});

	it('is left out when the scale has fewer than two different numbers', () => {
		expect(vatusaProgress(marks(3), [])).toBeNull();
		expect(vatusaProgress(marks(3), scaleOf(3))).toBeNull();
		expect(vatusaProgress(marks(3), scaleOf(3, 3, null))).toBeNull();
	});

	it('reads the scale’s numbers in any order', () => {
		expect(vatusaProgress(marks(4), scaleOf(4, 3, 2, 1))).toBe(5);
	});
});

describe('gradesheetLink', () => {
	it('is the gradesheet’s page on the live site', () => {
		expect(gradesheetLink('made-up-sheet')).toBe(LINK);
	});
});

describe('gradesheetNotes', () => {
	it('is the lesson plan, the result and the link for a gradesheet with nothing else', () => {
		expect(gradesheetNotes(sheet())).toBe(
			`<p><b>X-GC-1 Made-up lesson</b><br>Passed</p>${LINK_PART}`
		);
	});

	it('holds every part in order, with Not observed and Next the only labels', () => {
		const notes = gradesheetNotes(
			sheet({
				result: 'not-passed',
				scenarioName: 'Made-up Push',
				difficulty: 'medium',
				generalComments: 'A steady lesson.',
				outline: [
					{ title: 'Brief', items: [{ title: 'Runways', items: [] }] },
					{ title: 'Debrief', items: [] }
				],
				lines: [
					line(),
					line({
						number: '1.2',
						name: 'Hold a made-up aircraft',
						mark: { position: 2, number: 2, label: 'Shaky' },
						reason: 'situational-awareness',
						comment: 'Crossed the hold line.'
					}),
					line({ number: '1.3', name: 'Hand off', mark: 'not-observed', required: false }),
					line({
						number: '1.4',
						name: 'Read a strip',
						mark: { position: 4, number: null, label: 'Strong' },
						comment: 'Quick.'
					}),
					line({ number: '1.5', name: 'Amend a route', mark: 'not-observed', comment: 'No time.' })
				],
				nextPlanCode: 'X-GC-2',
				nextPlanTitle: 'Another made-up lesson'
			})
		);

		expect(notes).toBe(
			[
				'<p><b>X-GC-1 Made-up lesson</b><br>Not passed<br>Made-up Push, medium</p>',
				'<p>A steady lesson.</p>',
				'<ul><li>Brief<ul><li>Runways</li></ul></li><li>Debrief</li></ul>',
				'<ul>',
				'<li>1.1 Taxi a made-up aircraft: 3 Steady</li>',
				'<li>1.2 Hold a made-up aircraft: 2 Shaky [Situational awareness] Crossed the hold line.</li>',
				'<li>1.4 Read a strip: Strong Quick.</li>',
				'</ul>',
				'<p><b>Not observed</b></p>',
				'<ul><li>1.3 Hand off</li><li>1.5 Amend a route: No time.</li></ul>',
				'<p><b>Next</b>: X-GC-2 Another made-up lesson</p>',
				LINK_PART
			].join('')
		);
	});

	it('names each result, and a scenario with no difficulty', () => {
		expect(gradesheetNotes(sheet({ result: 'neutral', scenarioName: 'Made-up Push' }))).toBe(
			`<p><b>X-GC-1 Made-up lesson</b><br>Already passed<br>Made-up Push</p>${LINK_PART}`
		);
	});

	it('names an incomplete lesson', () => {
		expect(gradesheetNotes(sheet({ result: 'incomplete' }))).toBe(
			`<p><b>X-GC-1 Made-up lesson</b><br>Incomplete</p>${LINK_PART}`
		);
	});

	it('leaves out a repeat’s hidden line, from the notes and from the progress', () => {
		const repeat = sheet({
			lines: [
				{
					taskId: 'made-up-t0',
					number: '1.0',
					name: 'Start a made-up aircraft',
					required: true,
					mark: null,
					metBy: 'made-up-earlier-sheet'
				},
				line({ mark: { position: 4, number: 4, label: 'Sharp' } })
			]
		});

		expect(gradesheetNotes(repeat)).toBe(
			'<p><b>X-GC-1 Made-up lesson</b><br>Passed</p>' +
				'<ul><li>1.1 Taxi a made-up aircraft: 4 Sharp</li></ul>' +
				LINK_PART
		);
		expect(gradesheetRecord(repeat).record.score).toBe(5);
	});

	it('has only Not observed when every task was not observed', () => {
		const notes = gradesheetNotes(
			sheet({
				lines: [
					line({ mark: 'not-observed' }),
					line({ number: '1.2', name: 'Hold a made-up aircraft', mark: 'not-observed' })
				]
			})
		);

		expect(notes).toBe(
			'<p><b>X-GC-1 Made-up lesson</b><br>Passed</p>' +
				'<p><b>Not observed</b></p>' +
				'<ul><li>1.1 Taxi a made-up aircraft</li><li>1.2 Hold a made-up aircraft</li></ul>' +
				LINK_PART
		);
	});

	it('escapes everything typed or copied, so none of it is a tag', () => {
		const typed = '<script>alert("x")</script> & <b>bold</b>';
		const safe = '&lt;script&gt;alert("x")&lt;/script&gt; &amp; &lt;b&gt;bold&lt;/b&gt;';
		const notes = gradesheetNotes(
			sheet({
				planTitle: typed,
				scenarioName: typed,
				generalComments: typed,
				outline: [{ title: typed, items: [] }],
				lines: [
					line({ name: typed, mark: { position: 1, number: 1, label: typed }, comment: typed }),
					line({ name: typed, mark: 'not-observed', comment: typed })
				],
				nextPlanCode: 'X-GC-2',
				nextPlanTitle: typed
			})
		);

		expect(notes).toBe(
			[
				`<p><b>X-GC-1 ${safe}</b><br>Passed<br>${safe}</p>`,
				`<p>${safe}</p>`,
				`<ul><li>${safe}</li></ul>`,
				`<ul><li>1.1 ${safe}: 1 ${safe} ${safe}</li></ul>`,
				`<p><b>Not observed</b></p><ul><li>1.1 ${safe}: ${safe}</li></ul>`,
				`<p><b>Next</b>: X-GC-2 ${safe}</p>`,
				LINK_PART
			].join('')
		);
	});

	it('escapes an entity typed as text', () => {
		expect(gradesheetNotes(sheet({ generalComments: 'Use &lt; here' }))).toContain(
			'<p>Use &amp;lt; here</p>'
		);
	});

	it('has no newlines: each line break typed is a <br>', () => {
		const notes = gradesheetNotes(
			sheet({
				generalComments: '  First line.\r\nSecond line.\n\n\nThird.\rFourth.\u{2028}Fifth.\n',
				lines: [line({ comment: 'One.\nTwo.' })]
			})
		);

		expect(notes).toContain('<p>First line.<br>Second line.<br>Third.<br>Fourth.<br>Fifth.</p>');
		expect(notes).toContain('<li>1.1 Taxi a made-up aircraft: 3 Steady One.<br>Two.</li>');
		expect(notes).not.toMatch(/[\r\n\u{2028}\u{2029}]/u);
	});

	it('has no times', () => {
		const notes = gradesheetNotes(sheet({ generalComments: 'Fine.', lines: [line()] }));

		expect(notes).not.toMatch(/2026|15:04|01:05|1:05/);
	});

	it('is never trimmed', () => {
		const long = 'x'.repeat(200_000);

		expect(gradesheetNotes(sheet({ generalComments: long }))).toContain(`<p>${long}</p>`);
	});
});

describe('the notes’ size', () => {
	it('is counted in bytes, not characters', () => {
		expect(notesBytes('abc')).toBe(3);
		expect(notesBytes('é')).toBe(2);
		expect(notesBytes('—')).toBe(3);
		expect(notesBytes('a&amp;')).toBe(6);
	});

	it('fits at exactly 65,535 bytes, and is over by each byte past it', () => {
		expect(notesTooLongBy('x'.repeat(65_535))).toBe(0);
		expect(notesTooLongBy('x'.repeat(65_536))).toBe(1);
		expect(notesTooLongBy('')).toBe(0);
	});

	it('is over in bytes while under in characters', () => {
		const notes = 'é'.repeat(40_000);

		expect(notes.length).toBeLessThan(65_535);
		expect(notesTooLongBy(notes)).toBe(80_000 - 65_535);
	});

	it('says by how much, as Finish words it', () => {
		expect(tooLongMessage(1234)).toBe(
			'This is too long for VATUSA by about 1,234 characters. Shorten the comments.'
		);
		expect(tooLongMessage(1)).toBe(
			'This is too long for VATUSA by about 1 characters. Shorten the comments.'
		);
	});
});

describe('gradesheetRecord', () => {
	it('is the record VATUSA is sent: teacher, Zulu start, position, duration, where, progress, notes', () => {
		const given = sheet({ lines: [line(), line({ mark: 'not-observed' })] });

		expect(gradesheetRecord(given)).toEqual({
			studentCid: '1000611',
			instructorCid: '1000612',
			record: {
				sessionDate: '2026-11-20 15:04',
				position: 'XXX_GND',
				duration: '01:05',
				location: 2,
				otsStatus: 0,
				score: 4, // 3 on 1 to 4 is 3.67
				notes: gradesheetNotes(given)
			},
			bytes: notesBytes(gradesheetNotes(given)),
			tooLongBy: 0
		});
	});

	it('is a recommendation (ots_status 3) when it recommended the student for the rating exam, and 0 when it ended training without one', () => {
		const status = (endsCourse: RecordSheet['endsCourse']) =>
			gradesheetRecord(sheet({ endsCourse })).record.otsStatus;
		expect(status('rating-exam')).toBe(3);
		expect(status('certification-update')).toBe(0);
	});

	it('sends where it was taught as VATUSA numbers it', () => {
		const where = (location: RecordSheet['location']) =>
			gradesheetRecord(sheet({ location })).record.location;

		expect([where('classroom'), where('live'), where('sweatbox')]).toEqual([0, 1, 2]);
	});

	it('writes the duration as hours and minutes, each two digits', () => {
		const duration = (durationMinutes: number) =>
			gradesheetRecord(sheet({ durationMinutes })).record.duration;

		expect([duration(5), duration(60), duration(1439)]).toEqual(['00:05', '01:00', '23:59']);
	});

	it('leaves the progress out when every task was not observed', () => {
		const record = gradesheetRecord(sheet({ lines: [line({ mark: 'not-observed' })] }));

		expect(record.record.score).toBeNull();
	});

	it('counts the escaped notes: over the limit by what escaping and accents add', () => {
		// The rest of the notes, around the general comments.
		const around = notesBytes(gradesheetNotes(sheet({ generalComments: 'x' }))) - 1;
		const room = 65_535 - around;

		const fits = gradesheetRecord(sheet({ generalComments: 'x'.repeat(room) }));
		expect(fits).toMatchObject({ bytes: 65_535, tooLongBy: 0 });

		const over = gradesheetRecord(sheet({ generalComments: 'x'.repeat(room + 1) }));
		expect(over).toMatchObject({ bytes: 65_536, tooLongBy: 1 });
		expect(over.record.notes).toContain('x'.repeat(room + 1));

		// `&` is five bytes once escaped, `é` two.
		const escaped = gradesheetRecord(sheet({ generalComments: 'x'.repeat(room - 1) + '&' }));
		expect(escaped.tooLongBy).toBe(4);
		const accented = gradesheetRecord(sheet({ generalComments: 'x'.repeat(room - 1) + 'é' }));
		expect(accented.tooLongBy).toBe(1);
	});
});
