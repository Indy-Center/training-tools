import { describe, expect, it } from 'vitest';
import {
	blankReport,
	canReport,
	checkReport,
	finishChoices,
	ctrsMode,
	inPageOrder,
	isExaminerFor,
	notesHtml,
	otsChoices,
	positionOptions,
	readReport,
	reportConfirmation,
	reportDraft,
	SESSION_LOCATIONS,
	type ReportValues
} from './ctrs';

const teacher = { cid: '1000001', initials: 'AB' };
const enrollment = {
	cid: '2000002',
	course: 'T-RC',
	status: 'in-training',
	teacher: 'AB',
	reInstructor: null as string | null
};

const good: ReportValues = {
	start: '2026-10-06T23:30:00.000Z',
	duration: '1:15',
	position: 'IND_GND',
	location: '1',
	otsStatus: '0',
	finish: '',
	score: '',
	lesson: 'A-GC-2',
	notes: 'Worked ground through a busy push.'
};

describe('canReport', () => {
	it('lets the assigned teacher report', () => {
		expect(canReport(enrollment, teacher)).toBe(true);
	});

	it('lets the examiner on the card report', () => {
		expect(
			canReport(
				{ ...enrollment, status: 'rating-exam', teacher: 'ZZ', reInstructor: 'AB' },
				teacher
			)
		).toBe(true);
	});

	it('refuses another teacher, a closed card, and their own enrollment', () => {
		expect(canReport({ ...enrollment, teacher: 'ZZ' }, teacher)).toBe(false);
		expect(canReport({ ...enrollment, status: 'waitlist' }, teacher)).toBe(false);
		expect(canReport({ ...enrollment, status: 'certification-update' }, teacher)).toBe(false);
		expect(canReport({ ...enrollment, cid: teacher.cid }, teacher)).toBe(false);
	});
});

describe('isExaminerFor', () => {
	it('is only the examiner on the card, at the exam stage', () => {
		const exam = { ...enrollment, status: 'rating-exam', teacher: 'ZZ', reInstructor: '1000001' };
		expect(isExaminerFor(exam, teacher)).toBe(true);
		expect(isExaminerFor({ ...exam, status: 'needs-catp' }, teacher)).toBe(false);
		expect(isExaminerFor({ ...exam, reInstructor: 'ZZ' }, teacher)).toBe(false);
	});

	// The result moves the card, and nobody examines their own student.
	it('is never the student’s own teacher', () => {
		const exam = { ...enrollment, status: 'rating-exam', teacher: 'AB', reInstructor: 'AB' };
		expect(isExaminerFor(exam, teacher)).toBe(false);
	});
});

describe('otsChoices', () => {
	it('offers an exam result only to the examiner', () => {
		expect(otsChoices(false).map((choice) => choice.value)).toEqual([0]);
		expect(otsChoices(true).map((choice) => choice.value)).toEqual([0, 1, 2]);
	});
});

describe('finishChoices', () => {
	it('is where the course goes next, for the teacher whose training it is', () => {
		expect(finishChoices(enrollment, teacher)).toEqual(['rating-exam']);
		expect(finishChoices({ ...enrollment, course: 'A-GC' }, teacher)).toEqual([
			'certification-update'
		]);
		expect(finishChoices({ ...enrollment, course: 'CUSTOM' }, teacher)).toEqual([
			'rating-exam',
			'certification-update'
		]);
	});

	it('is nothing once training is over, or for someone else', () => {
		expect(finishChoices({ ...enrollment, status: 'rating-exam' }, teacher)).toEqual([]);
		expect(finishChoices({ ...enrollment, teacher: 'ZZ' }, teacher)).toEqual([]);
	});
});

describe('blankReport', () => {
	it('starts at now, to the minute, in UTC, with position and duration left to fill in', () => {
		const blank = blankReport(new Date('2026-10-06T23:41:09.512Z'));
		expect(blank).toMatchObject({
			start: '2026-10-06T23:41:00.000Z',
			position: '',
			duration: ''
		});
	});

	it('starts on the sweatbox', () => {
		expect(blankReport(new Date()).location).toBe('2');
	});
});

describe('SESSION_LOCATIONS', () => {
	it("keeps VATUSA's numbers", () => {
		const byLabel = Object.fromEntries(SESSION_LOCATIONS.map((l) => [l.label, l.value]));
		expect(byLabel).toEqual({ Classroom: 0, 'Live network': 1, Sweatbox: 2 });
	});
});

describe('readReport', () => {
	it('trims, and upper-cases the position', () => {
		const form = new Map<string, string>([
			['position', ' ind_twr '],
			['lesson', ' a-gc-2 '],
			['notes', '  fine  ']
		]);
		const values = readReport({ get: (name) => form.get(name) ?? null });
		expect(values).toMatchObject({
			position: 'IND_TWR',
			lesson: 'A-GC-2',
			notes: 'fine',
			start: ''
		});
	});

	it('reads the start as sent, and no longer a date and time', () => {
		const form = new Map<string, string>([
			['start', '2026-11-21T18:00:00.000Z'],
			['date', '2026-11-21'],
			['time', '18:00']
		]);
		const values = readReport({ get: (name) => form.get(name) ?? null });
		expect(values.start).toBe('2026-11-21T18:00:00.000Z');
		expect(values).not.toHaveProperty('date');
		expect(values).not.toHaveProperty('time');
	});
});

describe('reportDraft', () => {
	it('keeps a draft saved with a start as it is', () => {
		expect(
			reportDraft({ start: '2026-11-21T18:00:00.000Z', duration: '1:00', notes: 'Pushback.' })
		).toEqual({ start: '2026-11-21T18:00:00.000Z', duration: '1:00', notes: 'Pushback.' });
	});

	it('turns an older draft’s date and Zulu time into a start', () => {
		expect(reportDraft({ date: '2026-11-21', time: '8:05', lesson: 'S-GC-4' })).toEqual({
			start: '2026-11-21T08:05:00.000Z',
			lesson: 'S-GC-4'
		});
	});

	it('drops an older draft’s date and time when either is not valid, keeping the rest', () => {
		expect(reportDraft({ date: '2026-02-30', time: '18:00', position: 'XXX_GND' })).toEqual({
			position: 'XXX_GND'
		});
		expect(reportDraft({ date: '2026-11-21', time: '', notes: 'Taxi.' })).toEqual({
			notes: 'Taxi.'
		});
	});

	it('keeps only the draft’s own fields, as text', () => {
		expect(reportDraft({ finish: 'rating-exam', otsStatus: '1', score: 3, lesson: 'A' })).toEqual({
			lesson: 'A'
		});
	});
});

describe('positionOptions', () => {
	const catalogue = [
		{ callsign: 'XXX_GND', shortName: 'XXX GND' },
		{ callsign: 'XXX_TWR', shortName: 'XXX LC' },
		{ callsign: 'XXX_83_CTR', shortName: 'QRS 83' },
		{ callsign: 'XXX_TMU', shortName: null }
	];
	const callsigns = (query: string) =>
		positionOptions(catalogue, query).map((option) => [option.callsign, option.typed]);

	it('matches the callsign or the short name, ignoring case', () => {
		expect(callsigns('twr')).toEqual([['XXX_TWR', false]]);
		expect(callsigns('lc')).toEqual([['XXX_TWR', false]]);
		expect(callsigns('qrs')).toEqual([['XXX_83_CTR', false]]);
		expect(callsigns('')).toHaveLength(4);
	});

	it('offers a callsign VATUSA takes that is not listed, upper-cased, as typed', () => {
		expect(callsigns('xxx_831_ctr')).toEqual([['XXX_831_CTR', true]]);
		expect(callsigns(' yyy_app ')).toEqual([['YYY_APP', true]]);
	});

	it('does not offer a listed callsign twice, or text VATUSA would refuse', () => {
		expect(callsigns('xxx_gnd')).toEqual([['XXX_GND', false]]);
		expect(callsigns('ground')).toEqual([]);
	});

	it('with no catalogue, offers only what is typed', () => {
		expect(positionOptions([], 'XXX_GND')).toEqual([
			{ callsign: 'XXX_GND', shortName: null, typed: true }
		]);
		expect(positionOptions([], 'XXX')).toEqual([]);
	});
});

describe('notesHtml', () => {
	it('keeps paragraphs and line breaks, however the browser sent them', () => {
		expect(notesHtml('Taxi flow.\r\nHold short calls.\r\n\r\n\r\nNext: departures.')).toBe(
			'<p>Taxi flow.<br>Hold short calls.</p><p>Next: departures.</p>'
		);
	});

	it('shows what was typed, never as a tag', () => {
		expect(notesHtml('Spacing <3 nm & closing <b>fast</b>')).toBe(
			'<p>Spacing &lt;3 nm &amp; closing &lt;b&gt;fast&lt;/b&gt;</p>'
		);
	});
});

describe('checkReport', () => {
	it('turns a good form into what VATUSA is sent', () => {
		expect(checkReport(good, { examiner: false, finish: [] })).toEqual({
			ok: true,
			record: {
				sessionDate: '2026-10-06 23:30',
				position: 'IND_GND',
				duration: '01:15',
				location: 1,
				otsStatus: 0,
				score: null,
				// The lesson number leads the notes: VATUSA has no field for it.
				notes: `<p>[A-GC-2] ${good.notes}</p>`
			},
			start: new Date('2026-10-06T23:30:00.000Z'),
			finish: null,
			examResult: null
		});
	});

	it('sends a start given with an offset as Zulu', () => {
		const result = checkReport(
			{ ...good, start: '2026-10-06T19:30-04:00' },
			{ examiner: false, finish: [] }
		);
		expect(result).toMatchObject({ ok: true, record: { sessionDate: '2026-10-06 23:30' } });
	});

	it('refuses a start that is missing or not a date, against the start', () => {
		const allowed = { examiner: false, finish: [] };
		for (const start of ['', 'yesterday', '2026-02-30T18:00:00.000Z', '2026-10-06', '18:00']) {
			expect(checkReport({ ...good, start }, allowed)).toEqual({
				ok: false,
				problems: [{ field: 'start', message: 'Give the date and time it started.' }]
			});
		}
	});

	it('refuses a lesson number that is missing or too long, and notes it would push over the limit', () => {
		const allowed = { examiner: false, finish: [] };
		expect(checkReport({ ...good, lesson: '' }, allowed).ok).toBe(false);
		expect(checkReport({ ...good, lesson: 'A'.repeat(21) }, allowed).ok).toBe(false);

		const room = 10_000 - '[A-GC-2] '.length;
		expect(checkReport({ ...good, notes: 'x'.repeat(room) }, allowed).ok).toBe(true);
		expect(checkReport({ ...good, notes: 'x'.repeat(room + 1) }, allowed).ok).toBe(false);
	});

	it('keeps progress', () => {
		const result = checkReport({ ...good, score: '4' }, { examiner: false, finish: [] });
		expect(result).toMatchObject({ ok: true, record: { score: 4 } });
	});

	it('names everything wrong at once, each with the field it belongs to', () => {
		const result = checkReport(
			{
				...good,
				start: '',
				duration: '00:00',
				position: 'INDY GROUND',
				location: '7',
				otsStatus: '1',
				finish: 'rating-exam',
				score: '6',
				lesson: '',
				notes: ''
			},
			{ examiner: false, finish: [] }
		);
		expect(result).toEqual({
			ok: false,
			problems: [
				{ field: 'start', message: 'Give the date and time it started.' },
				{ field: 'duration', message: 'Give the duration as hours and minutes, like 01:30.' },
				{
					field: 'position',
					message: 'Give the position the way it is logged on, like IND_GND or ZID_CTR.'
				},
				{ field: 'location', message: 'Choose where the session took place.' },
				{ field: null, message: "Only the student's examiner can report a rating exam result." },
				{
					field: null,
					message: 'That is not yours to do, or it has already been done. Reload the page.'
				},
				{ field: 'score', message: 'Progress is a whole number from 1 to 5, or left blank.' },
				{ field: 'lesson', message: 'Give the lesson number, like A-GC-2.' },
				{ field: 'notes', message: 'Write some notes on the session.' }
			]
		});
	});

	it('puts a lesson number and notes that are too long against their fields', () => {
		const result = checkReport(
			{ ...good, lesson: 'A'.repeat(21), notes: 'x'.repeat(10_000) },
			{ examiner: false, finish: [] }
		);
		expect(result).toEqual({
			ok: false,
			problems: [
				{
					field: 'lesson',
					message: 'Keep the lesson number to 20 characters, like A-GC-2.'
				},
				{ field: 'notes', message: 'Keep the notes under 10,000 characters.' }
			]
		});
	});

	it('takes a typed callsign that no catalogue lists', () => {
		expect(
			checkReport({ ...good, position: 'XXX_831_CTR' }, { examiner: false, finish: [] })
		).toMatchObject({ ok: true, record: { position: 'XXX_831_CTR' } });
	});

	it('refuses a duration of a day or more, which VATUSA cannot read', () => {
		expect(checkReport({ ...good, duration: '24:00' }, { examiner: false, finish: [] }).ok).toBe(
			false
		);
		expect(checkReport({ ...good, duration: '1:75' }, { examiner: false, finish: [] }).ok).toBe(
			false
		);
	});

	it('takes an exam result only from the examiner', () => {
		expect(checkReport({ ...good, otsStatus: '1' }, { examiner: false, finish: [] }).ok).toBe(
			false
		);
		expect(checkReport({ ...good, otsStatus: '1' }, { examiner: true, finish: [] })).toMatchObject({
			ok: true,
			record: { otsStatus: 1 }
		});
	});

	it('says which way an exam result moves the card', () => {
		const result = (otsStatus: string) =>
			checkReport({ ...good, otsStatus }, { examiner: true, finish: [] });

		expect(result('1')).toMatchObject({ examResult: 'passed' });
		expect(result('2')).toMatchObject({ examResult: 'not-passed' });
		expect(result('0')).toMatchObject({ examResult: null });
	});

	// A recommendation is the teacher's report, not a result.
	it('has no exam result on a report that recommends for the exam', () => {
		expect(
			checkReport({ ...good, finish: 'rating-exam' }, { examiner: false, finish: ['rating-exam'] })
		).toMatchObject({ examResult: null });
	});
});

describe('checkReport, ending the training', () => {
	it('flags a recommendation on VATUSA when the course goes to a rating exam', () => {
		const result = checkReport(
			{ ...good, finish: 'rating-exam' },
			{ examiner: false, finish: ['rating-exam'] }
		);
		expect(result).toMatchObject({ ok: true, finish: 'rating-exam', record: { otsStatus: 3 } });
	});

	it('sends no flag for a course with no exam', () => {
		const result = checkReport(
			{ ...good, finish: 'certification-update' },
			{ examiner: false, finish: ['certification-update'] }
		);
		expect(result).toMatchObject({
			ok: true,
			finish: 'certification-update',
			record: { otsStatus: 0 }
		});
	});

	it('refuses an ending the course does not have, and a recommendation sent by hand', () => {
		expect(
			checkReport(
				{ ...good, finish: 'certification-update' },
				{ examiner: false, finish: ['rating-exam'] }
			).ok
		).toBe(false);
		expect(
			checkReport({ ...good, finish: 'rating-exam' }, { examiner: false, finish: [] }).ok
		).toBe(false);
		expect(checkReport({ ...good, otsStatus: '3' }, { examiner: true, finish: [] }).ok).toBe(false);
	});
});

describe('reportConfirmation', () => {
	const student = { name: 'Jo Rivera', course: 'S-GC' };

	it('asks before a recommendation', () => {
		expect(reportConfirmation({ ...student, finish: 'rating-exam', examResult: null })).toEqual({
			title: 'Recommend Jo Rivera for a rating exam?',
			message:
				"This files the report, marks their training complete and notifies instructors they're ready for a rating exam.\n\nThis cannot be undone.",
			confirmLabel: 'File and recommend'
		});
	});

	it('asks before completing a course, saying what it applies', () => {
		expect(
			reportConfirmation({
				name: 'Jo Rivera',
				course: 'A-GC',
				finish: 'certification-update',
				examResult: null
			})
		).toEqual({
			title: 'Complete the course for Jo Rivera?',
			message:
				'This files the report. Applies the A-GC certification and sends it to the TA to audit.\n\nThis cannot be undone.',
			confirmLabel: 'File and complete'
		});
	});

	it('asks before an exam result, either way', () => {
		expect(reportConfirmation({ ...student, finish: null, examResult: 'passed' })).toEqual({
			title: 'Rating exam passed?',
			message:
				'This files the report with the rating exam passed for Jo Rivera. Applies the certification and sends it to the TA to audit.\n\nThis cannot be undone.',
			confirmLabel: 'File as passed'
		});
		expect(reportConfirmation({ ...student, finish: null, examResult: 'not-passed' })).toEqual({
			title: 'Rating exam not passed?',
			message:
				'This files the report with the rating exam not passed for Jo Rivera. The TA decides what further training they get.\n\nThis cannot be undone.',
			confirmLabel: 'File as not passed'
		});
	});

	it('asks nothing for an ordinary session', () => {
		expect(reportConfirmation({ ...student, finish: null, examResult: null })).toBeNull();
	});
});

describe('inPageOrder', () => {
	it('lists the problems as the fields come down the page, those with no field last', () => {
		const problem = (field: string | null) => ({ field, message: `${field}` }) as never;
		expect(
			inPageOrder([
				problem(null),
				problem('notes'),
				problem('start'),
				problem('lesson'),
				problem('score'),
				problem('location'),
				problem('position'),
				problem('duration')
			]).map((p) => p.field)
		).toEqual(['start', 'duration', 'position', 'location', 'score', 'lesson', 'notes', null]);
	});
});

describe('ctrsMode', () => {
	it('is live only when it says so', () => {
		expect(ctrsMode('live')).toBe('live');
		expect(ctrsMode(' LIVE ')).toBe('live');
		expect(ctrsMode('test')).toBe('test');
		expect(ctrsMode('yes')).toBe('test');
		expect(ctrsMode(undefined)).toBe('test');
	});
});
