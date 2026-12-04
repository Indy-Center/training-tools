import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database } from '$lib/server/db';
import { testDb } from '$lib/server/test-db';
import { CMS_ENV, fakeCms } from '$lib/testing/cms';
import { routeFetch } from '$lib/testing/fetch';
import { IDENTITY_ENV, identityBeside, testSession } from '$lib/testing/identity';
import { JIRA_ENV, fakeBoard } from '$lib/testing/jira';
import { STUDENT, TEACHER, seedGradesheet, seedStudent } from '$lib/testing/seed';
import { load } from './+page.server';

/**
 * A request's report on its page: averages, reasons and times for that
 * student, a training admin's alone. The request (`req-1`, card `TRK-1`)
 * keeps the CMS fake's X-GC edition 1. Every person is made up.
 */

const NOW = new Date('2026-12-01T15:00:00Z');
const ADMIN = testSession({ cid: '3000011', name: 'Pat Admin' }, ['training:admin']);
const STAFF = testSession({ cid: '3000012', name: 'Lee Staff' }, ['training:students:manage']);
const TEACHING = testSession({ cid: TEACHER.cid, name: 'Sam Teacher' }, []);

let db: Database;
let cms: ReturnType<typeof fakeCms>;
const env = { ...IDENTITY_ENV, ...CMS_ENV, ...JIRA_ENV } as unknown as Partial<Env>;

beforeEach(async () => {
	db = testDb();
	vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
	vi.spyOn(console, 'error').mockImplementation(() => {});
	vi.spyOn(console, 'warn').mockImplementation(() => {});
	vi.spyOn(console, 'info').mockImplementation(() => {});
	vi.spyOn(console, 'log').mockImplementation(() => {});
	const { users } = await seedStudent(db, {
		request: { status: 'in-training', editionId: 'x-gc-v1', editionNumber: 1 }
	});
	const trk = fakeBoard({ 'TRK-1': { status: 'In Training' } });
	cms = fakeCms();
	vi.stubGlobal('fetch', identityBeside(routeFetch(cms, trk), { users }).fetch);
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

function open(session = ADMIN): Promise<any> {
	return load({
		locals: { db, session },
		platform: { env },
		params: { cid: STUDENT.cid, key: 'TRK-1' }
	} as unknown as Parameters<typeof load>[0]) as Promise<any>;
}

/** X-GC-1 below the minimum, then passed on a repeat; and another request's lesson. */
async function seedLessons() {
	await seedGradesheet(db, {
		id: 'sheet-1',
		startedAt: new Date('2026-11-10T15:00:00Z'),
		durationMinutes: 50,
		result: 'not-passed',
		lines: [
			{
				taskId: 'plan-x-gc-1-t1',
				number: '1.1',
				name: 'Issue a made-up clearance',
				required: true,
				mark: { position: 2, number: 2, label: 'Shaky' },
				reason: 'knowledge',
				comment: 'Forgot the squawk.'
			}
		]
	});
	await seedGradesheet(db, { id: 'sheet-2', startedAt: new Date('2026-11-12T15:00:00Z') });
	await seedGradesheet(db, {
		id: 'sheet-3',
		enrollmentId: 'req-other',
		cid: '1000177',
		lines: []
	});
}

describe('/students/[cid]/enrollments/[key] report', () => {
	it('gives a training admin the student’s averages, reasons and times on this request', async () => {
		await seedLessons();

		const { report } = await open();

		expect(report.lessons).toBe(2);
		expect(report.averages.summary).toEqual({ first: 2, latest: 3, grades: 1, below: 1 });
		expect(report.reasons[0]).toMatchObject({ label: 'S-GC', all: 1 });
		expect(report.reasons[0].counts.knowledge).toBe(1);
		expect(report.times).toContainEqual({
			label: 'X-GC-1 Made-up lesson X-GC-1',
			depth: 2,
			planned: 60,
			first: 50,
			total: 110,
			students: 1
		});
	});

	it('leaves out a voided lesson', async () => {
		await seedLessons();
		await seedGradesheet(db, {
			id: 'sheet-4',
			startedAt: new Date('2026-11-01T15:00:00Z'),
			voidedAt: NOW,
			voidedByCid: '3000011',
			voidReason: 'Wrong lesson plan.',
			lines: [
				{
					taskId: 'plan-x-gc-1-t1',
					number: '1.1',
					name: 'Issue a made-up clearance',
					required: true,
					mark: { position: 1, number: 1, label: 'Lost' },
					reason: 'skill',
					comment: 'Made-up.'
				}
			]
		});

		expect((await open()).report.averages.summary.first).toBe(2);
	});

	it('has no report before a lesson is filed', async () => {
		expect(await open()).toMatchObject({ report: null, reportUnreadable: false });
	});

	it('shows no report, only that it can’t be read, while the CMS is down with no copy', async () => {
		await seedLessons();
		cms.fail('down');

		expect(await open()).toMatchObject({ report: null, reportUnreadable: true });
	});

	it('gives no report to staff who aren’t training admins, or to a teacher', async () => {
		await seedLessons();

		expect((await open(STAFF)).report).toBeNull();
		expect((await open(TEACHING)).report).toBeNull();
	});
});
