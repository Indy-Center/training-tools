import { afterEach, describe, expect, it, vi } from 'vitest';
import { testDb } from '$lib/server/test-db';
import { IDENTITY_ENV, identityBeside, testSession } from '$lib/testing/identity';
import { enrollmentsTable } from '$lib/db/schema/enrollments';
import { STUDENT, TEACHER, seedGradesheet, seedStudent } from '$lib/testing/seed';
import { fakeVatusaRecords } from '$lib/testing/vatusa';
import { fakeCache } from '$lib/testing/cache';
import { load } from './+page.server';

afterEach(() => {
	vi.unstubAllGlobals();
	vi.useRealTimers();
	vi.restoreAllMocks();
});

const ADMIN = ['training:admin'];
const STAFF = ['training:certifications:edit'];
const ENV = { ...IDENTITY_ENV, VATUSA_API_KEY: 'made-up-key' };
/** A staff member or training admin looking at the student. */
const VIEWER = '2000077';

/** The student's records: one of Indy Center's, one of another facility's. */
const RECORDS = {
	[STUDENT.cid]: [
		{ id: 81, session_date: '2026-10-05 23:00:00', position: 'XXX_GND' },
		{ id: 82, session_date: '2026-06-01 22:00:00', position: 'YYY_DEL', facility_id: 'ZXX' }
	]
};

async function setUp() {
	const db = testDb();
	const { users } = await seedStudent(db);
	const ctrs = fakeVatusaRecords(RECORDS);
	vi.stubGlobal('fetch', identityBeside(ctrs.fetch, { users }).fetch);
	vi.spyOn(console, 'info').mockImplementation(() => {});
	return { db, ctrs };
}

async function run(db: ReturnType<typeof testDb>, viewer: { cid: string; roles?: string[] }) {
	return (await load({
		locals: { db, session: testSession({ cid: viewer.cid }, viewer.roles ?? []) },
		params: { cid: STUDENT.cid },
		platform: { env: ENV }
	} as unknown as Parameters<typeof load>[0])) as any;
}

const ids = (data: any) => data.records?.map((record: any) => record.id);

/** A row as its key and, for a gradesheet, its result, whether VATUSA holds it, and its link. */
const row = (record: any) => [
	record.key,
	record.lesson && {
		result: record.lesson.result?.label ?? null,
		filed: record.lesson.filed,
		linked: record.lesson.linked
	}
];

/**
 * Gradesheets on two of the student's requests: on the first, one VATUSA holds
 * as record 81 and a later one it doesn't yet; on a second, closed request, a
 * later one not passed (its one line below the minimum).
 */
async function seedSecondRequest(db: ReturnType<typeof testDb>) {
	await db.insert(enrollmentsTable).values({
		id: 'req-2',
		cid: STUDENT.cid,
		course: 'S-GC',
		status: 'completed',
		teacher: TEACHER.initials,
		submittedName: 'Jo Rivera',
		jiraIssueKey: 'TRK-2'
	});
	await seedGradesheet(db, {
		id: 'sheet-3',
		vatusaRecordId: 81,
		startedAt: new Date('2026-10-05T23:00:00Z'),
		filedAt: new Date('2026-10-06T00:00:00Z')
	});
	await seedGradesheet(db);
	await seedGradesheet(db, {
		id: 'sheet-2',
		enrollmentId: 'req-2',
		startedAt: new Date('2026-11-12T15:00:00Z'),
		filedAt: new Date('2026-11-12T16:00:00Z'),
		result: 'not-passed',
		lines: [
			{
				taskId: 'plan-x-gc-1-t1',
				number: '1.1',
				name: 'Issue a made-up clearance',
				required: true,
				mark: { position: 1, number: 1, label: 'Starting' },
				reason: 'skill',
				comment: ''
			}
		]
	});
}

describe('/students/[cid] training records', () => {
	it("shows a training admin every facility's records, newest first", async () => {
		const { db } = await setUp();
		expect(ids(await run(db, { cid: VIEWER, roles: ADMIN }))).toEqual([81, 82]);
	});

	it("shows certification staff and a teacher only Indy Center's", async () => {
		const { db } = await setUp();
		expect(ids(await run(db, { cid: VIEWER, roles: STAFF }))).toEqual([81]);
		expect(ids(await run(db, { cid: TEACHER.cid }))).toEqual([81]);
	});

	it('loads the rest of the page, with no records, when VATUSA is down', async () => {
		const { db, ctrs } = await setUp();
		ctrs.answer('list', 'down');
		vi.spyOn(console, 'error').mockImplementation(() => {});

		const data = await run(db, { cid: VIEWER, roles: ADMIN });
		expect(data.records).toEqual([]);
		expect(data.vatusaReadable).toBe(false);
		expect(data.person.name).toBe('Jo Rivera');
		expect(data.enrollments).toHaveLength(1);
	});

	it('lists, as staff, the gradesheets of every request among the records, newest first', async () => {
		const { db } = await setUp();
		await seedSecondRequest(db);

		const data = await run(db, { cid: VIEWER, roles: ADMIN });
		expect(data.vatusaReadable).toBe(true);
		expect(data.records.map(row)).toEqual([
			['gradesheet:sheet-2', { result: 'Not passed', filed: false, linked: true }],
			['gradesheet:sheet-1', { result: 'Passed', filed: false, linked: true }],
			['gradesheet:sheet-3', { result: 'Passed', filed: true, linked: true }],
			['record:82', null]
		]);
	});

	it('shows each gradesheet’s result as stored, judging nothing again from its lines', async () => {
		const { db } = await setUp();
		// Its one line is at the minimum, which alone would pass.
		await seedGradesheet(db, { result: 'incomplete' });

		const data = await run(db, { cid: VIEWER, roles: ADMIN });
		expect(data.records.map(row)[0]).toEqual([
			'gradesheet:sheet-1',
			{ result: 'Incomplete', filed: false, linked: true }
		]);
	});

	it('lists the gradesheets under the unreadable line when VATUSA is down', async () => {
		const { db, ctrs } = await setUp();
		await seedSecondRequest(db);
		ctrs.answer('list', 'down');
		vi.spyOn(console, 'error').mockImplementation(() => {});

		const data = await run(db, { cid: VIEWER, roles: ADMIN });
		expect(data.vatusaReadable).toBe(false);
		expect(data.records.map(row)).toEqual([
			['gradesheet:sheet-2', { result: 'Not passed', filed: null, linked: true }],
			['gradesheet:sheet-1', { result: 'Passed', filed: null, linked: true }],
			['gradesheet:sheet-3', { result: 'Passed', filed: null, linked: true }]
		]);
	});

	it('asks VATUSA once for two loads within 15 minutes', async () => {
		const { db, ctrs } = await setUp();
		vi.stubGlobal('caches', { default: fakeCache().cache });
		vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-20T18:00:00Z') });

		await run(db, { cid: VIEWER, roles: ADMIN });
		vi.setSystemTime(new Date('2026-11-20T18:14:00Z'));
		expect(ids(await run(db, { cid: TEACHER.cid }))).toEqual([81]);
		expect(ctrs.sent('list')).toHaveLength(1);
	});

	it('asks VATUSA once for two loads at once', async () => {
		const { db, ctrs } = await setUp();
		await Promise.all([
			run(db, { cid: VIEWER, roles: ADMIN }),
			run(db, { cid: VIEWER, roles: ADMIN })
		]);
		expect(ctrs.sent('list')).toHaveLength(1);
	});

	it('shows the copy kept when VATUSA refuses later', async () => {
		const { db, ctrs } = await setUp();
		vi.stubGlobal('caches', { default: fakeCache().cache });
		vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-20T18:00:00Z') });

		await run(db, { cid: VIEWER, roles: ADMIN });
		ctrs.answer('list', { refuse: 'Not allowed' });
		vi.setSystemTime(new Date('2026-11-20T19:00:00Z'));

		expect(ids(await run(db, { cid: VIEWER, roles: ADMIN }))).toEqual([81, 82]);
		expect(ctrs.sent('list')).toHaveLength(2);
	});
});
