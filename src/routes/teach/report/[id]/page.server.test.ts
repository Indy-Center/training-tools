import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database } from '$lib/server/db';
import { testDb } from '$lib/server/test-db';
import { routeFetch } from '$lib/testing/fetch';
import { IDENTITY_ENV, identityBeside, testSession } from '$lib/testing/identity';
import { seedStudent, STUDENT, TEACHER } from '$lib/testing/seed';
import { load } from './+page.server';

const CMS_URL = 'https://cms.example.com';
const ENV = { ...IDENTITY_ENV, CMS_URL, TRAINING_API_TOKEN: 'made-up-token' };

let db: Database;
let error: ReturnType<typeof vi.spyOn>;
const cms = vi.fn<typeof fetch>();

beforeEach(async () => {
	db = testDb();
	cms.mockReset();
	error = vi.spyOn(console, 'error').mockImplementation(() => {});
	const { users } = await seedStudent(db);
	vi.stubGlobal(
		'fetch',
		identityBeside(routeFetch({ origin: CMS_URL, fetch: cms }), { users }).fetch
	);
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

async function loaded() {
	return (await load({
		locals: { db, session: testSession({ cid: TEACHER.cid, name: 'Sam Teacher' }) },
		params: { id: 'req-1' },
		platform: { env: ENV }
	} as unknown as Parameters<typeof load>[0])) as { positions: { callsign: string }[] };
}

/** A made-up catalogue position. */
const position = (callsign: string, retired: boolean) => ({
	id: `id-${callsign}`,
	callsign,
	name: 'Made-up Sector',
	shortName: callsign.replace('_', ' '),
	radioName: 'Made-up Radio',
	frequency: 121_900_000,
	retired
});

describe('/teach/report/[id] load: who may file', () => {
	it('refuses a member who is not a teacher with a 403 and its message', async () => {
		const refused = await Promise.resolve(
			load({
				locals: { db, session: testSession({ cid: STUDENT.cid, name: 'Jo Rivera' }) },
				params: { id: 'req-1' },
				platform: { env: ENV }
			} as unknown as Parameters<typeof load>[0])
		).catch((e: unknown) => e);

		expect(refused).toMatchObject({
			status: 403,
			body: { message: 'Only teachers can file a training report.' }
		});
	});
});

describe('/teach/report/[id] load: positions', () => {
	it('offers the CMS catalogue’s positions, retired ones left out', async () => {
		cms.mockResolvedValue(
			Response.json({
				positions: [
					position('XXX_GND', false),
					position('XXX_DEL', true),
					position('XXX_TWR', false)
				]
			})
		);

		const data = await loaded();

		expect(data.positions.map((p) => p.callsign)).toEqual(['XXX_GND', 'XXX_TWR']);
	});

	it('offers none, and logs it, when the catalogue cannot be read', async () => {
		cms.mockRejectedValue(new TypeError('fetch failed'));

		const data = await loaded();

		expect(data.positions).toEqual([]);
		expect(error).toHaveBeenCalledWith(
			'The CMS catalogue could not be read for the training report:',
			expect.anything()
		);
	});
});
