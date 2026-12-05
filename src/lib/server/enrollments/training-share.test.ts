import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import type { Database } from '$lib/server/db';
import { enrollmentsTable } from '$lib/db/schema/enrollments';
import { testDb } from '$lib/server/test-db';
import type { CtrsRecord } from '$lib/server/ctrs-records';
import { gradesheetLink } from '$lib/gradesheet-ctrs';
import { routeFetch } from '$lib/testing/fetch';
import { seedGradesheet, seedStudent, STUDENT as SEEDED, TEACHER } from '$lib/testing/seed';
import { fakeVatusaRecords, type SeededRecord } from '$lib/testing/vatusa';
import { TEACHER_FIELD, type JiraStatusIssue } from '$lib/server/jira/status';
import { applyIssueMove } from './status-sync';
import { withdrawEnrollment } from '.';
import {
	examinerShare,
	forgetShares,
	readAllSavedShares,
	readSavedShares,
	readTrainingShares,
	saveShares,
	shareText,
	teacherShares,
	trainingShares
} from './training-share';

// Made-up people: the student and three teachers.
const STUDENT = 1000100;
const AB = 1000200;
const CD = 1000300;
const EF = 1000400;

/** A request whose card shows `teacher`, holding `teacherCid` behind it or none. */
const named = (teacher: string | null, teacherCid: string | null = null) => ({
	teacher,
	teacherCid
});

let nextId = 1;

/** A record as VATUSA lists it: a lesson by default. */
function record(fields: Partial<CtrsRecord> = {}): CtrsRecord {
	return {
		id: nextId++,
		studentId: STUDENT,
		instructorId: AB,
		sessionDate: '2026-09-01 18:00:00',
		facility: 'ZID',
		position: 'XXX_APP',
		otsStatus: 0,
		duration: '01:00:00',
		notes: null,
		score: 4,
		location: 2,
		...fields
	};
}

const hours = (h: number) => `${String(h).padStart(2, '0')}:00:00`;

/** Each teacher's seconds, as a plain object, for comparing. */
function seconds(shares: ReturnType<typeof trainingShares>) {
	return shares.known ? Object.fromEntries(shares.byTeacher) : null;
}

describe('trainingShares', () => {
	it('is each teacher’s lesson time on the rating’s positions', () => {
		const shares = trainingShares('T-RC', [
			record({ instructorId: AB, duration: '02:00:00' }),
			record({ instructorId: CD, duration: '01:30:00', position: 'XXX_DEP' }),
			record({ instructorId: AB, duration: '00:30:00', position: 'XXX_N_APP' })
		]);
		expect(shares).toEqual({
			known: true,
			totalSeconds: 4 * 3600,
			byTeacher: new Map([
				[String(AB), 2.5 * 3600],
				[String(CD), 1.5 * 3600]
			])
		});
	});

	it('counts each course’s own positions and no others', () => {
		const at = (...positions: string[]) =>
			positions.map((position, i) => record({ position, instructorId: AB + i }));
		const all = at('XXX_DEL', 'XXX_GND', 'XXX_TWR', 'XXX_APP', 'XXX_DEP', 'XXX_CTR', 'XXX_FSS');
		const taught = (course: string) => {
			const shares = trainingShares(course, all);
			return shares.known ? [...shares.byTeacher.keys()].map((cid) => Number(cid) - AB) : null;
		};
		expect(taught('S-GC')).toEqual([0, 1]);
		expect(taught('A-LC')).toEqual([2]);
		expect(taught('T-RC')).toEqual([3, 4]);
		expect(taught('E-RC')).toEqual([5]);
	});

	it('counts records at any facility', () => {
		const shares = trainingShares('T-RC', [
			record({ instructorId: AB, facility: 'ZID' }),
			record({ instructorId: CD, facility: 'ZAU', position: 'YYY_APP' })
		]);
		expect(seconds(shares)).toEqual({ [AB]: 3600, [CD]: 3600 });
	});

	it('leaves exams out, but not a recommendation', () => {
		const shares = trainingShares('T-RC', [
			record({ instructorId: AB }),
			record({ instructorId: CD, otsStatus: 2, sessionDate: '2026-09-02 18:00:00' }),
			record({ instructorId: EF, otsStatus: 3 })
		]);
		expect(seconds(shares)).toEqual({ [AB]: 3600, [EF]: 3600 });
	});

	it('leaves out a record with no duration or no instructor', () => {
		const shares = trainingShares('T-RC', [
			record({ instructorId: AB }),
			record({ instructorId: CD, duration: null }),
			record({ instructorId: null, duration: hours(5) })
		]);
		expect(seconds(shares)).toEqual({ [AB]: 3600 });
	});

	it('counts since the latest passed exam on the rating below', () => {
		const shares = trainingShares('T-RC', [
			record({ instructorId: AB, sessionDate: '2026-03-01 18:00:00' }),
			// The S2 exam passed: the training for S3 starts after it.
			record({ position: 'XXX_TWR', otsStatus: 1, sessionDate: '2026-04-01 18:00:00' }),
			record({ instructorId: CD, sessionDate: '2026-05-01 18:00:00' }),
			// An exam on the rating below that wasn't passed, and a pass on another rating's positions,
			// change nothing.
			record({ position: 'XXX_TWR', otsStatus: 2, sessionDate: '2026-05-02 18:00:00' }),
			record({ position: 'XXX_CTR', otsStatus: 1, sessionDate: '2026-05-03 18:00:00' }),
			record({ instructorId: EF, sessionDate: '2026-06-01 18:00:00' })
		]);
		expect(seconds(shares)).toEqual({ [CD]: 3600, [EF]: 3600 });
	});

	it('takes the latest of several passed exams on the rating below, whatever the order', () => {
		const shares = trainingShares('A-LC', [
			record({ instructorId: CD, position: 'XXX_TWR', sessionDate: '2026-06-01 18:00:00' }),
			record({ position: 'XXX_GND', otsStatus: 1, sessionDate: '2026-05-01 18:00:00' }),
			record({ instructorId: AB, position: 'XXX_TWR', sessionDate: '2026-04-01 18:00:00' }),
			record({ position: 'XXX_DEL', otsStatus: 1, sessionDate: '2026-02-01 18:00:00' })
		]);
		expect(seconds(shares)).toEqual({ [CD]: 3600 });
	});

	it('counts every record on the rating’s positions when no exam below was passed', () => {
		const shares = trainingShares('E-RC', [
			record({ instructorId: AB, position: 'XXX_CTR', sessionDate: '2025-01-01 18:00:00' }),
			record({ instructorId: CD, position: 'XXX_CTR', sessionDate: '2026-01-01 18:00:00' })
		]);
		expect(seconds(shares)).toEqual({ [AB]: 3600, [CD]: 3600 });
	});

	it('leaves out the records it is told to', () => {
		const voided = record({ instructorId: CD, duration: hours(9) });
		const shares = trainingShares('T-RC', [record({ instructorId: AB }), voided], {
			leaveOut: (r) => r.id === voided.id
		});
		expect(seconds(shares)).toEqual({ [AB]: 3600 });
	});

	it('can’t tell with no counted time', () => {
		expect(trainingShares('T-RC', [])).toEqual({ known: false });
		expect(trainingShares('T-RC', [record({ position: 'XXX_TWR' })])).toEqual({ known: false });
		expect(trainingShares('T-RC', [record({ duration: '00:00:00' })])).toEqual({ known: false });
	});

	it('can’t tell for Custom Training or any course without a rating’s positions', () => {
		for (const course of ['CUSTOM', 'A-GC', 'S-LC', 'NOPE']) {
			expect(trainingShares(course, [record({ position: 'XXX_GND' })])).toEqual({ known: false });
		}
	});
});

describe('examinerShare', () => {
	const ab = { cid: String(AB), initials: 'AB' };
	const cd = { cid: String(CD), initials: 'CD' };
	const known = (byTeacher: Record<string, number>) => ({
		known: true as const,
		totalSeconds: Object.values(byTeacher).reduce((a, b) => a + b, 0),
		byTeacher: new Map(Object.entries(byTeacher))
	});

	it('lets a teacher who gave exactly 40% examine, even the assigned teacher', () => {
		const shares = known({ [AB]: 40, [CD]: 60 });
		expect(examinerShare(shares, ab, named('AB'))).toEqual({ may: true, percent: 40 });
	});

	it('refuses a teacher who gave over 40%', () => {
		const shares = known({ [AB]: 401, [CD]: 599 });
		expect(examinerShare(shares, ab, named('CD'))).toEqual({
			may: false,
			reason: 'over',
			percent: 40.1
		});
		expect(examinerShare(shares, cd, named('AB'))).toEqual({
			may: false,
			reason: 'over',
			percent: 59.9
		});
	});

	it('lets a teacher who gave none examine', () => {
		expect(examinerShare(known({ [CD]: 100 }), ab, named('CD'))).toEqual({
			may: true,
			percent: 0
		});
	});

	it('when it can’t tell, lets everyone but the assigned teacher, by initials or CID', () => {
		const unknown = { known: false as const };
		expect(examinerShare(unknown, ab, named('CD'))).toEqual({ may: true, percent: null });
		expect(examinerShare(unknown, ab, named('ab '))).toEqual({
			may: false,
			reason: 'assigned-teacher'
		});
		expect(examinerShare(unknown, ab, named(String(AB)))).toEqual({
			may: false,
			reason: 'assigned-teacher'
		});
	});

	it('when it can’t tell, takes the assigned teacher by the CID the request holds', () => {
		const unknown = { known: false as const };
		// The card shows AB's pair, but the student is CD's.
		expect(examinerShare(unknown, ab, named('AB', String(CD)))).toEqual({
			may: true,
			percent: null
		});
		expect(examinerShare(unknown, cd, named('AB', String(CD)))).toEqual({
			may: false,
			reason: 'assigned-teacher'
		});
	});
});

describe('teacherShares', () => {
	it('lists each teacher’s time and share, most first', () => {
		const shares = {
			known: true as const,
			totalSeconds: 4 * 3600,
			byTeacher: new Map([
				[String(AB), 3600],
				[String(CD), 3 * 3600]
			])
		};
		expect(teacherShares(shares)).toEqual([
			{ cid: String(CD), seconds: 3 * 3600, percent: 75 },
			{ cid: String(AB), seconds: 3600, percent: 25 }
		]);
	});

	it('lists no one when it can’t tell', () => {
		expect(teacherShares({ known: false })).toEqual([]);
	});
});

describe('shareText', () => {
	it('rounds, but says more than 40% where rounding would say 40', () => {
		expect(shareText(40)).toBe('40%');
		expect(shareText(40.4)).toBe('more than 40%');
		expect(shareText(40.5)).toBe('41%');
		expect(shareText(66.6)).toBe('67%');
		expect(shareText(12.2)).toBe('12%');
	});
});

describe('readTrainingShares', () => {
	const ENV = { VATUSA_API_KEY: 'made-up-key' };
	const REQUEST = { id: 'req-9', cid: String(STUDENT), course: 'T-RC' };
	const READ_AT = new Date('2026-11-20T12:00:00Z');
	let db: Database;
	let vatusa: ReturnType<typeof fakeVatusaRecords>;

	const lesson = (id: number, instructor: number, over: Partial<SeededRecord> = {}) => ({
		id,
		instructor_id: instructor,
		position: 'XXX_APP',
		duration: '01:00:00',
		...over
	});

	beforeEach(() => {
		db = testDb();
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		vatusa = fakeVatusaRecords({
			[STUDENT]: [lesson(71_001, AB), lesson(71_002, CD, { duration: '03:00:00' })]
		});
		vi.stubGlobal('fetch', routeFetch(vatusa));
	});

	afterEach(() => {
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	it('reads VATUSA live', async () => {
		const read = await readTrainingShares(db, ENV, REQUEST);
		expect(read.from).toBe('live');
		expect(examinerShare(read.shares, { cid: String(AB), initials: null }, named(null))).toEqual({
			may: true,
			percent: 25
		});
		expect(examinerShare(read.shares, { cid: String(CD), initials: null }, named(null))).toEqual({
			may: false,
			reason: 'over',
			percent: 75
		});
	});

	it('leaves out a voided gradesheet’s record, by its id or by its link', async () => {
		vatusa = fakeVatusaRecords({
			[STUDENT]: [
				lesson(71_001, AB),
				lesson(71_002, CD),
				lesson(71_003, EF, { notes: `Taught. ${gradesheetLink('sheet-b')}` }),
				lesson(71_004, EF)
			]
		});
		vi.stubGlobal('fetch', routeFetch(vatusa));
		const voided = { voidedAt: READ_AT, voidedByCid: '1000900', voidReason: 'Made up' };
		const student = { cid: String(STUDENT), course: 'T-RC' };
		await seedGradesheet(db, { ...student, ...voided, id: 'sheet-a', vatusaRecordId: 71_002 });
		await seedGradesheet(db, { ...student, ...voided, id: 'sheet-b' });
		// Not voided: its record counts.
		await seedGradesheet(db, { ...student, id: 'sheet-c', vatusaRecordId: 71_004 });

		const { shares } = await readTrainingShares(db, ENV, REQUEST);
		expect(shares.known && Object.fromEntries(shares.byTeacher)).toEqual({
			[AB]: 3600,
			[EF]: 3600
		});
	});

	it('uses the saved shares when VATUSA fails, and can’t tell with none saved', async () => {
		vatusa.answer('list', 'down');
		expect(await readTrainingShares(db, ENV, REQUEST)).toEqual({
			shares: { known: false },
			from: 'none',
			readAt: null
		});

		await saveShares(
			db,
			REQUEST,
			{ known: true, totalSeconds: 100, byTeacher: new Map([[String(AB), 100]]) },
			READ_AT
		);
		vatusa.answer('list', 500);
		const read = await readTrainingShares(db, ENV, REQUEST);
		expect(read.from).toBe('saved');
		expect(read.readAt).toEqual(READ_AT);
		expect(
			examinerShare(read.shares, { cid: String(AB), initials: null }, named(null))
		).toMatchObject({
			may: false,
			percent: 100
		});
	});

	it('uses the saved shares with no API key', async () => {
		await saveShares(
			db,
			REQUEST,
			{ known: true, totalSeconds: 100, byTeacher: new Map([[String(AB), 40]]) },
			READ_AT
		);
		const read = await readTrainingShares(db, {}, REQUEST);
		expect(read.from).toBe('saved');
	});

	it('doesn’t ask VATUSA for Custom Training', async () => {
		const read = await readTrainingShares(db, ENV, { ...REQUEST, course: 'CUSTOM' });
		expect(read).toEqual({ shares: { known: false }, from: 'none', readAt: null });
		expect(vatusa.calls).toEqual([]);
	});
});

describe('saved shares', () => {
	const REQUEST = { id: 'req-9' };
	let db: Database;

	beforeEach(() => {
		db = testDb();
	});

	it('keeps the latest read and when, and forgets them', async () => {
		const first = new Date('2026-11-20T12:00:00Z');
		const second = new Date('2026-11-20T12:10:00Z');
		await saveShares(
			db,
			REQUEST,
			{ known: true, totalSeconds: 10, byTeacher: new Map([[String(AB), 10]]) },
			first
		);
		await saveShares(
			db,
			REQUEST,
			{
				known: true,
				totalSeconds: 30,
				byTeacher: new Map([
					[String(AB), 10],
					[String(CD), 20]
				])
			},
			second
		);
		expect(await readSavedShares(db, REQUEST)).toEqual({
			shares: {
				known: true,
				totalSeconds: 30,
				byTeacher: new Map([
					[String(AB), 10],
					[String(CD), 20]
				])
			},
			from: 'saved',
			readAt: second
		});

		await saveShares(db, REQUEST, { known: false }, second);
		expect(await readSavedShares(db, REQUEST)).toEqual({
			shares: { known: false },
			from: 'saved',
			readAt: second
		});

		await forgetShares(db, REQUEST.id);
		expect(await readSavedShares(db, REQUEST)).toEqual({
			shares: { known: false },
			from: 'none',
			readAt: null
		});
	});

	it('reads every request’s saved shares at once, for a list', async () => {
		const at = new Date('2026-11-20T12:00:00Z');
		await saveShares(
			db,
			{ id: 'req-a' },
			{ known: true, totalSeconds: 10, byTeacher: new Map([[String(AB), 10]]) },
			at
		);
		await saveShares(db, { id: 'req-b' }, { known: false }, at);

		expect(await readAllSavedShares(db)).toEqual(
			new Map([
				['req-a', { known: true, totalSeconds: 10, byTeacher: new Map([[String(AB), 10]]) }],
				['req-b', { known: false }]
			])
		);
	});
});

describe('saved shares go when the card leaves Rating Exam', () => {
	const NOW = new Date('2026-11-20T15:00:00Z');
	let db: Database;

	const card = (status: string): JiraStatusIssue => ({
		key: 'TRK-1',
		fields: { status: { name: status }, [TEACHER_FIELD]: { value: TEACHER.initials } }
	});
	const saved = async () => (await readSavedShares(db, { id: 'req-1' })).from;

	beforeEach(async () => {
		db = testDb();
		vi.spyOn(console, 'error').mockImplementation(() => {});
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		await seedStudent(db, { request: { status: 'rating-exam' } });
		await saveShares(
			db,
			{ id: 'req-1' },
			{ known: true, totalSeconds: 10, byTeacher: new Map([[String(AB), 10]]) },
			NOW
		);
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	it('stays while the card is read back at Rating Exam', async () => {
		await applyIssueMove(db, card('Rating Exam'), null, NOW);
		expect(await saved()).toBe('saved');
	});

	it.each(['Audit', 'Needs CATP', 'In Training', 'Removed'])(
		'goes when the card is read back at %s',
		async (status) => {
			await applyIssueMove(db, card(status), null, NOW);
			expect(await saved()).toBe('none');
		}
	);

	it('goes when the student withdraws', async () => {
		expect(await withdrawEnrollment(db, undefined, 'req-1', SEEDED.cid)).toBe('withdrawn');
		expect(await saved()).toBe('none');
	});

	// A training admin's allowance is for this exam alone.
	describe('and so do the allowed examiners', () => {
		const allowed = [{ cid: String(AB), by: '3000001', at: NOW.getTime() }];
		const kept = async () =>
			(await db.select().from(enrollmentsTable).where(eq(enrollmentsTable.id, 'req-1')))[0]
				.allowedExaminers;

		beforeEach(async () => {
			await db
				.update(enrollmentsTable)
				.set({ allowedExaminers: allowed })
				.where(eq(enrollmentsTable.id, 'req-1'));
		});

		it('stay while the card is read back at Rating Exam', async () => {
			await applyIssueMove(db, card('Rating Exam'), null, NOW);
			expect(await kept()).toEqual(allowed);
		});

		it.each(['Audit', 'Needs CATP', 'In Training', 'Removed'])(
			'go when the card is read back at %s',
			async (status) => {
				await applyIssueMove(db, card(status), null, NOW);
				expect(await kept()).toBeNull();
			}
		);

		it('go when the student withdraws', async () => {
			await withdrawEnrollment(db, undefined, 'req-1', SEEDED.cid);
			expect(await kept()).toBeNull();
		});
	});
});
