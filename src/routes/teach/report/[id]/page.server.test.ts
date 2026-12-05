import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database } from '$lib/server/db';
import { testDb } from '$lib/server/test-db';
import { routeFetch } from '$lib/testing/fetch';
import { IDENTITY_ENV, identityBeside, testSession } from '$lib/testing/identity';
import { seedStudent, STUDENT, TEACHER } from '$lib/testing/seed';
import { saveShares } from '$lib/server/enrollments/training-share';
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

describe('/teach/report/[id] load: the exam result, by the saved shares', () => {
	/**
	 * The examiner on the card, `share` seconds in 10,000 of the student's
	 * training theirs, at `level` on the course.
	 */
	async function examinerWith(share: number, level: 'teacher' | 'evaluator' = 'evaluator') {
		db = testDb();
		const { users } = await seedStudent(db, {
			qualification: { level },
			request: { status: 'rating-exam', teacher: 'ZZ', reInstructor: TEACHER.initials }
		});
		vi.stubGlobal(
			'fetch',
			identityBeside(routeFetch({ origin: CMS_URL, fetch: cms }), { users }).fetch
		);
		cms.mockResolvedValue(Response.json({ positions: [] }));
		const byTeacher = new Map([
			[TEACHER.cid, share],
			['1000777', 10_000 - share]
		]);
		await saveShares(
			db,
			{ id: 'req-1' },
			{ known: true, totalSeconds: 10_000, byTeacher },
			new Date()
		);
		const data = (await loaded()) as unknown as {
			otsChoices: { value: number }[];
			resultRefused: string | null;
		};
		return {
			choices: data.otsChoices.map((choice) => choice.value),
			refused: data.resultRefused
		};
	}

	it('offers the result to the examiner on the card who gave 40%', async () => {
		expect(await examinerWith(4_000)).toEqual({ choices: [0, 1, 2], refused: null });
	});

	it('offers only a lesson to the examiner on the card who no longer evaluates the course', async () => {
		expect(await examinerWith(4_000, 'teacher')).toEqual({ choices: [0], refused: null });
	});

	it('offers only a lesson to the examiner on the card who gave more, and says why', async () => {
		expect(await examinerWith(6_000)).toEqual({
			choices: [0],
			refused: "You gave 60% of their training, so you can't examine."
		});
		expect((await examinerWith(4_040)).refused).toBe(
			"You gave more than 40% of their training, so you can't examine."
		);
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
