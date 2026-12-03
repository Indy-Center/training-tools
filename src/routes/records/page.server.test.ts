import { afterEach, describe, expect, it, vi } from 'vitest';
import { testDb } from '$lib/server/test-db';
import { testSession } from '$lib/testing/identity';
import { seedGradesheet, seedStudent, STUDENT } from '$lib/testing/seed';
import { fakeVatusaRecords } from '$lib/testing/vatusa';
import type { readOwnRecords } from '$lib/server/own-records';
import { load as loadList } from './+page.server';
import { load as loadOne } from './[id]/+page.server';

afterEach(() => vi.unstubAllGlobals());

const platform = { env: { VATUSA_API_KEY: 'made-up-key' } };
const session = testSession({ cid: STUDENT.cid });

async function setup() {
	const db = testDb();
	await seedStudent(db);
	await seedGradesheet(db);
	const ctrs = fakeVatusaRecords({
		[STUDENT.cid]: [
			{ id: 501, session_date: '2026-11-05 18:00:00', notes: '<p>Fine.</p><script>x()</script>' }
		]
	});
	vi.stubGlobal('fetch', ctrs.fetch);
	vi.spyOn(console, 'error').mockImplementation(() => {});
	return { db, ctrs };
}

const list = async (db: Awaited<ReturnType<typeof setup>>['db'], signedIn = true) =>
	(await loadList({
		locals: { db, session: signedIn ? session : null },
		platform
	} as unknown as Parameters<typeof loadList>[0])) as unknown as Awaited<
		ReturnType<typeof readOwnRecords>
	>;

const one = (db: Awaited<ReturnType<typeof setup>>['db'], id: string) =>
	loadOne({
		locals: { db, session },
		params: { id },
		platform
	} as unknown as Parameters<typeof loadOne>[0]);

describe('/records', () => {
	it('lists the signed-in student’s records', async () => {
		const { db } = await setup();
		const data = await list(db);
		expect(data.vatusa).toBe('readable');
		expect(data.rows.map((row) => row.key)).toEqual(['gradesheet:sheet-1', 'record:501']);
	});

	it('is a 401 signed out', async () => {
		const { db } = await setup();
		await expect(list(db, false)).rejects.toMatchObject({ status: 401 });
	});

	it('gives the gradesheets alone when VATUSA is down', async () => {
		const { db, ctrs } = await setup();
		ctrs.answer('list', 'down');
		const data = await list(db);
		expect(data.vatusa).toBe('unreadable');
		expect(data.rows.map((row) => row.key)).toEqual(['gradesheet:sheet-1']);
	});
});

describe('/records/[id]', () => {
	it('gives the record with its notes cleaned', async () => {
		const { db } = await setup();
		const data = await one(db, '501');
		expect(data).toMatchObject({
			state: 'found',
			record: { id: 501, notes: '<p>Fine.</p>' }
		});
	});

	it('is a 404 for an id that is not the student’s', async () => {
		const { db } = await setup();
		await expect(one(db, '777')).rejects.toMatchObject({
			status: 404,
			body: { message: 'Not found' }
		});
	});

	it('says VATUSA can’t be read when it is down', async () => {
		const { db, ctrs } = await setup();
		ctrs.answer('list', 'down');
		expect(await one(db, '501')).toEqual({ state: 'unreadable' });
	});
});
