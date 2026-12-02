import { afterEach, describe, expect, it, vi } from 'vitest';
import { testDb } from '$lib/server/test-db';
import { IDENTITY_ENV, identityBeside, testSession } from '$lib/testing/identity';
import { STUDENT, TEACHER, seedStudent } from '$lib/testing/seed';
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
		expect(data.records).toBeNull();
		expect(data.person.name).toBe('Jo Rivera');
		expect(data.enrollments).toHaveLength(1);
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
