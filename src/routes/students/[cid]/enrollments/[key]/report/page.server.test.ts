import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database } from '$lib/server/db';
import { testDb } from '$lib/server/test-db';
import { CMS_ENV, fakeCms } from '$lib/testing/cms';
import { routeFetch } from '$lib/testing/fetch';
import { IDENTITY_ENV, identityBeside, testSession, type Reply } from '$lib/testing/identity';
import { JIRA_ENV, fakeBoard } from '$lib/testing/jira';
import { STUDENT, TEACHER, seedGradesheet, seedStudent } from '$lib/testing/seed';
import { load } from './+page.server';

/**
 * A request's report page: its Lesson plans for whoever may open the
 * request's page, and its report (averages, reasons and times for that
 * student), a training admin's alone. The request (`req-1`, card `TRK-1`)
 * keeps the CMS fake's X-GC edition 1. Every person is made up.
 */

const NOW = new Date('2026-12-01T15:00:00Z');
const ADMIN = testSession({ cid: '3000011', name: 'Pat Admin' }, ['training:admin']);
const STAFF = testSession({ cid: '3000012', name: 'Lee Staff' }, ['training:students:manage']);
const TEACHING = testSession({ cid: TEACHER.cid, name: 'Sam Teacher' }, []);
/** An active teacher with no qualification on the request's course. */
const UNQUALIFIED = { cid: '1000003', initials: 'UQ' };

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
	const seeded = await seedStudent(db, {
		request: { status: 'in-training', editionId: 'x-gc-v1', editionNumber: 1 }
	});
	const other = await seedStudent(db, {
		member: null,
		request: null,
		qualification: null,
		teacher: { cid: UNQUALIFIED.cid, initials: UNQUALIFIED.initials },
		teacherMember: { firstName: 'Ash', lastName: 'Other' }
	});
	const users: Record<string, Reply> = { ...seeded.users, ...other.users };
	const trk = fakeBoard({ 'TRK-1': { status: 'In Training' } });
	cms = fakeCms();
	vi.stubGlobal('fetch', identityBeside(routeFetch(cms, trk), { users }).fetch);
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

function open(session = ADMIN, key = 'TRK-1'): Promise<any> {
	return load({
		locals: { db, session },
		platform: { env },
		params: { cid: STUDENT.cid, key }
	} as unknown as Parameters<typeof load>[0]) as Promise<any>;
}

async function refusal(promise: Promise<unknown>) {
	try {
		await promise;
	} catch (thrown) {
		return thrown as { status: number; body?: { message: string } };
	}
	throw new Error('expected the load to refuse');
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

const rows = (data: any) =>
	data.plans.rows.map((row: { code: string; standing: string; gradesheet: string | null }) => [
		row.code,
		row.standing,
		row.gradesheet
	]);

describe('/students/[cid]/enrollments/[key]/report', () => {
	it('gives a training admin the lesson plans and the student’s report on this request', async () => {
		await seedLessons();

		const data = await open();

		expect(data.viewer).toBe('admin');
		expect(data.person).toEqual({ cid: STUDENT.cid, name: 'Jo Rivera' });
		expect(data.request).toEqual({
			key: 'TRK-1',
			course: 'S-GC',
			courseName: 'Simple Ground Control'
		});
		expect(rows(data)).toEqual([
			['X-GC-1', 'passed', 'sheet-2'],
			['X-GC-2', 'not-started', null]
		]);
		const { report } = data;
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

	it('gives the request’s teacher the lesson plans, linked, and no report', async () => {
		await seedLessons();

		const data = await open(TEACHING);

		expect(data.viewer).toBe('teacher');
		expect(rows(data)).toEqual([
			['X-GC-1', 'passed', 'sheet-2'],
			['X-GC-2', 'not-started', null]
		]);
		expect(data).toMatchObject({ report: null, reportUnreadable: false });
	});

	it('gives staff who aren’t training admins the lesson plans and no report', async () => {
		await seedLessons();

		const data = await open(STAFF);

		expect(data.viewer).toBe('staff');
		expect(data.plans.rows).toHaveLength(2);
		expect(data.report).toBeNull();
	});

	it.each([
		['a teacher not on the request', testSession({ cid: UNQUALIFIED.cid }, [])],
		['the student', testSession({ cid: STUDENT.cid }, [])]
	])('is a 404 to %s', async (_, session) => {
		await seedLessons();

		const thrown = await refusal(open(session));

		expect(thrown.status).toBe(404);
		expect(thrown.body?.message).toBe('No enrollment in the app for TRK-1.');
	});

	it('is a 404 for a key that isn’t this controller’s request', async () => {
		const thrown = await refusal(open(ADMIN, 'TRK-9'));

		expect(thrown.status).toBe(404);
		expect(thrown.body?.message).toBe('No enrollment in the app for TRK-9.');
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

		const data = await open();
		expect(data.report.averages.summary.first).toBe(2);
		expect(data.plans.rows[0].lessons).toBe(2);
	});

	it('has no report before a lesson is filed', async () => {
		expect(await open()).toMatchObject({ report: null, reportUnreadable: false });
	});

	it('shows no report, only that it can’t be read, while the CMS is down with no copy', async () => {
		await seedLessons();
		cms.fail('down');

		const data = await open();
		expect(data).toMatchObject({ report: null, reportUnreadable: true });
		expect(data.plans).toEqual({ unreadable: true, rows: [] });
	});
});
