import { afterEach, describe, expect, it, vi } from 'vitest';
import { enrollmentsTable } from '$lib/db/schema/enrollments';
import { gradesheetsTable } from '$lib/db/schema/gradesheets';
import { rosterMembersTable } from '$lib/db/schema/roster';
import { teachersTable } from '$lib/db/schema/teachers';
import { gradesheetLink } from '$lib/gradesheet-ctrs';
import { testDb } from '$lib/server/test-db';
import { fakeVatusaRecords, type SeededRecord } from '$lib/testing/vatusa';
import { rosterMember, seedGradesheet, seedStudent, STUDENT, TEACHER } from '$lib/testing/seed';
import { hasRecordsToShow, readOwnRecord, readOwnRecords } from './own-records';

afterEach(() => vi.unstubAllGlobals());

const ENV = { VATUSA_API_KEY: 'made-up-key' };
const NOW = new Date('2026-11-20T18:00:00Z');
const OPTIONS = { now: NOW, cache: null };
const OTHER_STUDENT = '1000199';
const COVER = '1000050';

/** A student with a request, a teacher on the roster, and VATUSA holding `records` for them. */
async function setup(records: SeededRecord[] = []) {
	const db = testDb();
	await seedStudent(db);
	const ctrs = fakeVatusaRecords({ [STUDENT.cid]: records });
	vi.stubGlobal('fetch', ctrs.fetch);
	return { db, ctrs };
}

const list = async (db: ReturnType<typeof testDb>, env: object = ENV) =>
	readOwnRecords(db, env, STUDENT.cid, OPTIONS);

describe('readOwnRecords', () => {
	it('lists gradesheets from every request and Indy Center records with none, newest first', async () => {
		const { db } = await setup([
			{
				id: 501,
				session_date: '2026-11-05 18:00:00',
				position: 'XXX_TWR',
				location: 1,
				duration: '01:30:00',
				instructor_id: Number(TEACHER.cid)
			},
			{ id: 502, session_date: '2026-11-12 18:00:00', position: 'XXX_GND', location: 2 },
			{ id: 503, session_date: '2026-11-16 18:00:00', ots_status: 1, position: 'XXX_GND' }
		]);
		await db.insert(enrollmentsTable).values({
			id: 'req-0',
			cid: STUDENT.cid,
			course: 'S-GC',
			status: 'completed',
			submittedName: 'Jo Rivera',
			jiraIssueKey: 'TRK-0'
		});
		await seedGradesheet(db, {
			id: 'old',
			enrollmentId: 'req-0',
			startedAt: new Date('2026-11-01T15:00:00Z'),
			planCode: 'X-GC-1'
		});
		await seedGradesheet(db, {
			id: 'new',
			startedAt: new Date('2026-11-10T15:00:00Z'),
			planCode: 'X-GC-2',
			planTitle: 'Made-up lesson X-GC-2',
			result: 'not-passed',
			durationMinutes: 75
		});
		await seedGradesheet(db, {
			id: 'repeat',
			startedAt: new Date('2026-10-20T15:00:00Z'),
			planCode: 'X-GC-3',
			result: 'neutral'
		});

		const { rows, vatusa } = await list(db);

		expect(vatusa).toBe('readable');
		expect(rows.map((row) => [row.key, row.href, row.day])).toEqual([
			['record:503', '/records/503', '2026-11-16'],
			['record:502', '/records/502', '2026-11-12'],
			['gradesheet:new', '/gradesheets/new', '2026-11-10'],
			['record:501', '/records/501', '2026-11-05'],
			['gradesheet:old', '/gradesheets/old', '2026-11-01'],
			['gradesheet:repeat', '/gradesheets/repeat', '2026-10-20']
		]);
		const byKey = Object.fromEntries(rows.map((row) => [row.key, row]));
		expect(byKey['gradesheet:new']).toMatchObject({
			name: 'X-GC-2 Made-up lesson X-GC-2',
			teacher: 'Sam Teacher',
			position: 'ZID_GND',
			minutes: 75,
			result: { label: 'Not passed', variant: 'orange' }
		});
		expect(byKey['gradesheet:old'].result).toEqual({ label: 'Passed', variant: 'green' });
		expect(byKey['gradesheet:repeat'].result).toEqual({
			label: 'Already passed',
			variant: 'gray'
		});
		expect(byKey['record:501']).toMatchObject({
			name: 'Network monitoring',
			teacher: 'Sam Teacher',
			position: 'XXX_TWR',
			minutes: 90,
			result: null
		});
		expect(byKey['record:502'].name).toBe('Training record');
		// An exam is listed, with its result.
		expect(byKey['record:503']).toMatchObject({
			name: 'Rating exam',
			result: { label: 'Exam passed', variant: 'green' }
		});
	});

	it('gives an incomplete gradesheet the Incomplete badge', async () => {
		const { db } = await setup();
		await seedGradesheet(db, { result: 'incomplete' });
		const { rows } = await list(db);
		expect(rows.map((row) => [row.key, row.result])).toEqual([
			['gradesheet:sheet-1', { label: 'Incomplete', variant: 'yellow' }]
		]);
	});

	it('leaves out other facilities’ records', async () => {
		const { db } = await setup([
			{ id: 601, facility_id: 'ZXX', session_date: '2026-11-05 18:00:00' },
			{ id: 602, session_date: '2026-11-06 18:00:00' }
		]);
		const { rows } = await list(db);
		expect(rows.map((row) => row.key)).toEqual(['record:602']);
	});

	it('lists a gradesheet’s own record once, as the gradesheet: by its id, or by its link before the id is kept', async () => {
		const { db } = await setup([
			{ id: 701, session_date: '2026-11-10 15:00:00' },
			{
				id: 702,
				session_date: '2026-11-11 15:00:00',
				notes: `<p>Taught. ${gradesheetLink('linked')}</p>`
			},
			{ id: 703, session_date: '2026-11-12 15:00:00', notes: '<p>On VATUSA’s own form.</p>' }
		]);
		await seedGradesheet(db, { id: 'kept', vatusaRecordId: 701 });
		await seedGradesheet(db, {
			id: 'linked',
			vatusaRecordId: null,
			startedAt: new Date('2026-11-11T15:00:00Z')
		});

		const { rows } = await list(db);

		expect(rows.map((row) => row.key).sort()).toEqual([
			'gradesheet:kept',
			'gradesheet:linked',
			'record:703'
		]);
	});

	it('marks a voided gradesheet and lists it, and neither it nor its record when filed for the wrong student', async () => {
		const { db } = await setup([
			{ id: 801, session_date: '2026-11-10 15:00:00' },
			{ id: 802, session_date: '2026-11-11 15:00:00' },
			{ id: 803, session_date: '2026-11-12 15:00:00' }
		]);
		const voided = { voidedAt: new Date('2026-11-13T10:00:00Z'), voidedByCid: TEACHER.cid };
		await seedGradesheet(db, {
			id: 'void-a',
			vatusaRecordId: 801,
			...voided,
			voidWrongStudent: false
		});
		await seedGradesheet(db, {
			id: 'void-b',
			vatusaRecordId: 802,
			...voided,
			voidWrongStudent: true
		});

		const { rows } = await list(db);

		expect(rows.map((row) => [row.key, row.result])).toEqual([
			['record:803', null],
			['gradesheet:void-a', { label: 'Voided', variant: 'gray' }]
		]);
	});

	it('lists only the signed-in student’s gradesheets', async () => {
		const { db } = await setup();
		await db.insert(rosterMembersTable).values(rosterMember({ cid: OTHER_STUDENT }));
		await seedGradesheet(db, { id: 'theirs', cid: OTHER_STUDENT });
		await seedGradesheet(db, { id: 'mine' });
		const { rows } = await list(db);
		expect(rows.map((row) => row.key)).toEqual(['gradesheet:mine']);
	});

	it('names a record’s instructor only when they are a teacher on the roster, never by CID', async () => {
		const { db } = await setup([
			{ id: 901, session_date: '2026-11-05 18:00:00', instructor_id: Number(COVER) },
			{ id: 902, session_date: '2026-11-06 18:00:00', instructor_id: null }
		]);
		await db
			.insert(rosterMembersTable)
			.values(rosterMember({ cid: COVER, firstName: 'Ola', lastName: 'Fern' }));
		const { rows } = await list(db);
		expect(rows.map((row) => row.teacher)).toEqual([null, null]);

		await db.insert(teachersTable).values({ cid: COVER, roles: ['MTR'] });
		expect((await list(db)).rows.find((row) => row.key === 'record:901')?.teacher).toBe('Ola Fern');
	});

	it('gives the gradesheets alone when VATUSA can’t be read', async () => {
		const { db, ctrs } = await setup([{ id: 501, session_date: '2026-11-05 18:00:00' }]);
		await seedGradesheet(db);
		vi.spyOn(console, 'error').mockImplementation(() => {});
		ctrs.answer('list', 'down');

		const { rows, vatusa } = await list(db);

		expect(vatusa).toBe('unreadable');
		expect(rows.map((row) => row.key)).toEqual(['gradesheet:sheet-1']);
	});

	it('gives the gradesheets alone with no key', async () => {
		const { db } = await setup([{ id: 501 }]);
		await seedGradesheet(db);
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const { rows, vatusa } = await list(db, {});
		expect(vatusa).toBe('unreadable');
		expect(rows).toHaveLength(1);
	});
});

describe('readOwnRecord', () => {
	const read = (db: ReturnType<typeof testDb>, id: string) =>
		readOwnRecord(db, ENV, STUDENT.cid, id, OPTIONS);

	it('gives one of the student’s records, its notes cleaned to the tags VATUSA keeps', async () => {
		const { db } = await setup([
			{
				id: 501,
				session_date: '2026-11-05 18:30:00',
				position: 'XXX_TWR',
				location: 1,
				duration: '01:30:00',
				instructor_id: Number(TEACHER.cid),
				notes:
					'<p>Good <b>work</b>.</p><script>alert(1)</script><img src="https://x.example/p.png"><a href="https://x.example/a" onclick="x()">more</a>'
			}
		]);

		const found = await read(db, '501');

		expect(found).toMatchObject({
			state: 'found',
			record: {
				id: 501,
				name: 'Network monitoring',
				day: '2026-11-05',
				teacher: 'Sam Teacher',
				position: 'XXX_TWR',
				minutes: 90,
				notes: '<p>Good <b>work</b>.</p><a href="https://x.example/a" rel="noopener">more</a>'
			}
		});
	});

	it('is none for an id that is not the student’s, not Indy Center’s, a gradesheet’s, or not a number', async () => {
		const { db, ctrs } = await setup([
			{ id: 501 },
			{ id: 502, facility_id: 'ZXX' },
			{ id: 503, session_date: '2026-11-10 15:00:00' }
		]);
		// Another student's record: VATUSA holds it, but not on this student's list.
		const other = fakeVatusaRecords({
			[STUDENT.cid]: [
				{ id: 501 },
				{ id: 502, facility_id: 'ZXX' },
				{ id: 503, session_date: '2026-11-10 15:00:00' }
			],
			[OTHER_STUDENT]: [{ id: 504 }]
		});
		vi.stubGlobal('fetch', other.fetch);
		void ctrs;
		await seedGradesheet(db, { id: 'kept', vatusaRecordId: 503 });

		expect(await read(db, '501')).toMatchObject({ state: 'found' });
		expect(await read(db, '504')).toBeNull();
		expect(await read(db, '502')).toBeNull();
		expect(await read(db, '503')).toBeNull();
		expect(await read(db, '999')).toBeNull();
		expect(await read(db, 'abc')).toBeNull();
		expect(await read(db, '501.5')).toBeNull();
	});

	it('says VATUSA can’t be read when it can’t', async () => {
		const { db, ctrs } = await setup([{ id: 501 }]);
		vi.spyOn(console, 'error').mockImplementation(() => {});
		ctrs.answer('list', 'down');
		expect(await read(db, '501')).toEqual({ state: 'unreadable' });
	});
});

describe('hasRecordsToShow', () => {
	const closed = { status: 'completed' as const };
	const has = (db: ReturnType<typeof testDb>, cid: string = STUDENT.cid, env: object = ENV) =>
		hasRecordsToShow(db, env, cid, OPTIONS);

	it('is false for someone with no gradesheet, no open request and no CTRS record', async () => {
		const { db } = await setup();
		await db.update(enrollmentsTable).set(closed);
		expect(await has(db)).toBe(false);
		expect(await has(db, OTHER_STUDENT)).toBe(false);
	});

	it('is true with an open request, and with a gradesheet after it closes', async () => {
		const { db } = await setup();
		expect(await has(db)).toBe(true);
		await db.update(enrollmentsTable).set(closed);
		await seedGradesheet(db, { id: 'past' });
		expect(await has(db)).toBe(true);
	});

	it('does not ask VATUSA when a gradesheet or an open request already counts', async () => {
		const { db, ctrs } = await setup([{ id: 501 }]);
		expect(await has(db)).toBe(true);
		expect(ctrs.calls).toEqual([]);
	});

	it('is true with an Indy Center CTRS record alone', async () => {
		const { db } = await setup([{ id: 501, session_date: '2026-11-05 18:00:00' }]);
		await db.update(enrollmentsTable).set(closed);
		expect(await has(db)).toBe(true);
	});

	it("does not count another facility's CTRS record", async () => {
		const { db } = await setup([{ id: 501, facility_id: 'ZXX' }]);
		await db.update(enrollmentsTable).set(closed);
		expect(await has(db)).toBe(false);
	});

	it('is false with VATUSA down and no gradesheet or open request', async () => {
		const { db, ctrs } = await setup([{ id: 501 }]);
		await db.update(enrollmentsTable).set(closed);
		vi.spyOn(console, 'error').mockImplementation(() => {});
		ctrs.answer('list', 'down');
		expect(await has(db)).toBe(false);
	});

	it('is still true with VATUSA down for someone with an open request', async () => {
		const { db, ctrs } = await setup();
		ctrs.answer('list', 'down');
		expect(await has(db)).toBe(true);
	});

	it('does not count a request at Audit, or a gradesheet filed for the wrong student', async () => {
		const { db } = await setup();
		await db.update(enrollmentsTable).set({ status: 'certification-update' });
		await seedGradesheet(db, {
			id: 'wrong',
			voidedAt: new Date('2026-11-13T10:00:00Z'),
			voidedByCid: TEACHER.cid,
			voidWrongStudent: true
		});
		expect(await has(db)).toBe(false);
	});
});

// The gradesheet table is only read through the module under test.
void gradesheetsTable;
