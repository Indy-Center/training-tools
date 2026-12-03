import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database } from '$lib/server/db';
import { testDb } from '$lib/server/test-db';
import { CMS_ENV, fakeCms, fakeEdition } from '$lib/testing/cms';
import { routeFetch } from '$lib/testing/fetch';
import { testSession } from '$lib/testing/identity';
import { seedStudent } from '$lib/testing/seed';
import { courseGradesheetsTable } from '$lib/db/schema/courses';
import { setGradesheets } from '$lib/server/courses/gradesheets';
import { Role } from '$lib/utils/permissions';
import { load } from './+page.server';

const NOON = new Date('2026-11-20T12:00:00Z');
const admin = testSession({ cid: '9870011', name: 'Mo Ferris' }, [Role.ADMIN]);
const staff = testSession({ cid: '9870013', name: 'Kit Lane' }, [
	Role.STUDENTS,
	Role.TEACHERS,
	Role.CERTIFICATIONS
]);

let db: Database;

beforeEach(() => {
	db = testDb();
	vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

/** A-GC on edition 2, S-LC on edition 1; the other courses have none. */
function cms() {
	const fake = fakeCms({
		editions: [
			fakeEdition({ course: { code: 'A-GC' }, version: { number: 2 } }),
			fakeEdition({ course: { code: 'S-LC' } })
		]
	});
	vi.stubGlobal('fetch', routeFetch(fake));
	return fake;
}

type Listed = {
	cmsUnreadable: boolean;
	courses: {
		code: string;
		name: string;
		on: boolean;
		noEdition: boolean;
		edition: number | null;
		inTraining: number;
		waiting: number;
	}[];
};

async function open(session = admin) {
	return (await load({
		locals: { session, db },
		platform: { env: CMS_ENV }
	} as unknown as Parameters<typeof load>[0])) as Listed;
}

let seeded = 0;
/** One request on a course at a status; each a different student. */
async function request(course: string, status: string, extra: object = {}) {
	seeded += 1;
	const n = String(2000000 + seeded);
	await seedStudent(db, {
		member: { cid: n },
		request: {
			id: `req-${n}`,
			cid: n,
			jiraIssueKey: `TRK-${n}`,
			course,
			status,
			...extra
		} as never,
		teacher: seeded === 1 ? undefined : null
	});
}

const row = (data: Listed, code: string) =>
	data.courses.find((course) => course.code === code) as Listed['courses'][number];

describe('/stats/courses', () => {
	it('sends staff without training:admin home, before reading anything', async () => {
		const fake = cms();

		await expect(async () => open(staff)).rejects.toMatchObject({ status: 303, location: '/' });
		expect(fake.calls).toEqual([]);
	});

	it('lists the courses in order, without Custom Training', async () => {
		cms();

		expect((await open()).courses.map((course) => course.code)).toEqual([
			'S-GC',
			'A-GC',
			'S-LC',
			'A-LC',
			'T-RC',
			'E-RC'
		]);
	});

	it('shows the switch and edition of a course on, one off, and one with no edition', async () => {
		cms();
		await setGradesheets(CMS_ENV as Partial<Env>, db, {
			code: 'A-GC',
			on: true,
			actor: '1',
			now: NOON
		});

		const data = await open();

		expect(row(data, 'A-GC')).toMatchObject({
			name: 'Advanced Ground Control',
			on: true,
			noEdition: false,
			edition: 2
		});
		expect(row(data, 'S-LC')).toMatchObject({ on: false, noEdition: false, edition: 1 });
		expect(row(data, 'S-GC')).toMatchObject({ on: false, noEdition: true, edition: null });
		expect(data.cmsUnreadable).toBe(false);
	});

	it('counts In Training alone, and waiting as /waitlist does, a student once per course', async () => {
		cms();
		await request('A-GC', 'in-training');
		await request('A-GC', 'in-training', { withdrawnAt: NOON });
		await request('A-GC', 'rating-exam');
		await request('A-GC', 'audit');
		await request('A-GC', 'waitlist');
		await request('A-GC', 'waitlist');
		await request('S-LC', 'waitlist');
		// One student on two courses counts once on each.
		await seedStudent(db, {
			member: { cid: '2999999' },
			teacher: null,
			request: {
				id: 'r-a',
				cid: '2999999',
				jiraIssueKey: 'TRK-A',
				course: 'A-GC',
				status: 'in-training'
			}
		});
		await seedStudent(db, {
			member: null,
			teacher: null,
			request: {
				id: 'r-b',
				cid: '2999999',
				jiraIssueKey: 'TRK-B',
				course: 'S-LC',
				status: 'in-training'
			}
		});

		const data = await open();

		expect(row(data, 'A-GC')).toMatchObject({ inTraining: 2, waiting: 2 });
		expect(row(data, 'S-LC')).toMatchObject({ inTraining: 1, waiting: 1 });
		expect(row(data, 'S-GC')).toMatchObject({ inTraining: 0, waiting: 0 });
	});

	it('keeps showing editions from their copies while the CMS is down', async () => {
		const fake = cms();
		await open();
		fake.fail('down');

		const data = await open();

		expect(row(data, 'A-GC').edition).toBe(2);
		expect(row(data, 'S-LC').edition).toBe(1);
		// A course whose "no edition" answer was never kept can't be told from a CMS that is down.
		expect(row(data, 'S-GC')).toMatchObject({ edition: null, noEdition: false });
	});

	it('with the CMS down and no copy shows the switch, no edition, and says so', async () => {
		cms().fail('down');
		await db
			.insert(courseGradesheetsTable)
			.values({ course: 'A-GC', switchedOn: true, changedBy: '1', changedAt: NOON });

		const data = await open();

		expect(row(data, 'A-GC')).toMatchObject({ on: true, noEdition: false, edition: null });
		expect(data.cmsUnreadable).toBe(true);
	});
});
