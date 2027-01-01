import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database } from '$lib/server/db';
import { testDb } from '$lib/server/test-db';
import type { InsertEnrollment } from '$lib/db/schema/enrollments';
import { lessonDraftsTable } from '$lib/db/schema/lessons';
import { formEvent } from '$lib/testing/event';
import { testSession } from '$lib/testing/identity';
import { ADMIN, requestOnFile, seedStudent, setRequest } from '$lib/testing/seed';
import { JIRA_ENV, fakeBoard } from '$lib/testing/jira';
import { syncEnrollmentIssue } from '$lib/server/enrollments/status-sync';
import { actions } from './+page.server';

/**
 * Change course by staff, on the in-memory D1 with TRK faked at `fetch`. The
 * card is written first (course and cleared dates together, then a note) and
 * the row follows once Jira has accepted. Every person is made up.
 */

const COURSE_FIELD = 'customfield_10241';
const ASSIGNED_FIELD = 'customfield_10289';
const COMPLETED_FIELD = 'customfield_10288';
const TEACHER_ASSIGNED_FIELD = 'customfield_10247';
const WRONG_STAGE = 'Only a student on the waitlist can change course.';
const ENV = JIRA_ENV as unknown as Env;

let db: Database;
let calls: { method: string; path: string; body: any }[];
let jiraRefuses: boolean;

const WAITING: Partial<InsertEnrollment> = {
	status: 'waitlist',
	teacher: null,
	course: 'S-LC',
	createdAt: new Date('2026-09-01T00:00:00Z'),
	announcedStatus: 'waitlist'
};

beforeEach(async () => {
	db = testDb();
	calls = [];
	jiraRefuses = false;
	await seedStudent(db, { request: WAITING });
	vi.stubGlobal(
		'fetch',
		vi.fn(async (url: string, init: { method: string; body?: string }) => {
			const path = new URL(url).pathname.replace('/rest/api/3', '');
			calls.push({
				method: init.method,
				path,
				body: init.body ? JSON.parse(init.body) : undefined
			});
			if (path.endsWith('/comment')) return Response.json({}, { status: 201 });
			if (init.method === 'PUT') {
				return jiraRefuses
					? Response.json({ errors: { x: 'no' } }, { status: 400 })
					: new Response(null, { status: 204 });
			}
			return Response.json({
				key: 'TRK-1',
				fields: { status: { name: 'Waitlist' }, updated: '2026-11-08T10:00:00.000Z' }
			});
		})
	);
});

const writes = () =>
	calls
		.filter((call) => call.method !== 'GET')
		.map((call) =>
			call.path.endsWith('/comment')
				? { comment: call.body.body.content.map((p: any) => p.content[0].text).join('\n') }
				: { fields: call.body.fields }
		);

function post(fields: Record<string, string>, roles = ['training:students:manage']) {
	return actions.changeCourse!(
		formEvent(fields, {
			db,
			session: testSession(ADMIN, roles),
			env: ENV,
			url: 'https://training.test/waitlist?/changeCourse'
		})
	) as Promise<any>;
}

describe('/waitlist ?/changeCourse', () => {
	it('writes the course and the cleared dates to the card together, notes who, then the row', async () => {
		await setRequest(db, {
			vatusaAssignedOn: '2026-10-01',
			vatusaCompletedOn: '2026-10-05',
			vatusaReminder: 'week-1'
		});
		const result = await post({ id: 'req-1', course: 'T-RC' });

		expect(result).toEqual({
			sheetDone:
				'Jo Rivera is now waiting for Terminal Radar Control. Any written-course dates are cleared.'
		});
		expect(writes().slice(0, 2)).toEqual([
			{
				fields: { [COURSE_FIELD]: { id: '10094' }, [ASSIGNED_FIELD]: null, [COMPLETED_FIELD]: null }
			},
			{
				comment:
					'Course changed from S-LC to T-RC by Pat Admin. (through training.flyindycenter.com)'
			}
		]);
		const row = await requestOnFile(db);
		expect(row).toMatchObject({
			course: 'T-RC',
			vatusaAssignedOn: null,
			vatusaCompletedOn: null,
			vatusaReminder: null
		});
	});

	it('keeps the date joined, and so the place in line', async () => {
		await post({ id: 'req-1', course: 'T-RC' });
		expect((await requestOnFile(db)).createdAt).toEqual(new Date('2026-09-01T00:00:00Z'));
	});

	it('leaves the dates alone, and out of the card write, when both courses need no exam', async () => {
		await setRequest(db, { course: 'S-GC' });
		const result = await post({ id: 'req-1', course: 'A-GC' });

		expect(result).toEqual({ sheetDone: 'Jo Rivera is now waiting for Advanced Ground Control.' });
		expect(writes()[0]).toEqual({ fields: { [COURSE_FIELD]: { id: '10091' } } });
		expect((await requestOnFile(db)).course).toBe('A-GC');
	});

	it('clears a kept edition, its passes and next lesson, as another course’s', async () => {
		await setRequest(db, {
			editionId: 'x-gc-v1',
			editionNumber: 1,
			editionOwedAt: new Date('2026-11-01T00:00:00Z'),
			lessonPasses: { 'plan-x-gc-1': 's1' },
			nextLessonPlanId: 'plan-x-gc-2'
		});
		await post({ id: 'req-1', course: 'T-RC' });
		expect(await requestOnFile(db)).toMatchObject({
			editionId: null,
			editionNumber: null,
			editionOwedAt: null,
			lessonPasses: null,
			nextLessonPlanId: null
		});
	});

	it('clears a placing and the plans it credited, as another course’s', async () => {
		await setRequest(db, {
			editionId: 'x-gc-v1',
			editionNumber: 1,
			placedPlanId: 'plan-x-gc-2',
			placedReason: 'Made-up reason.',
			placedBy: '3000001',
			placedAt: new Date('2026-11-01T00:00:00Z'),
			creditedPlanIds: ['plan-x-gc-1'],
			nextLessonPlanId: 'plan-x-gc-2',
			revision: 4
		});
		await post({ id: 'req-1', course: 'T-RC' });
		expect(await requestOnFile(db)).toMatchObject({
			placedPlanId: null,
			placedReason: null,
			placedBy: null,
			placedAt: null,
			creditedPlanIds: null,
			nextLessonPlanId: null,
			// A Place dialog opened before the change is refused as stale.
			revision: 5
		});
	});

	it('clears the teacher-assigned and gradesheets-ended days of a request back from Needs CATP', async () => {
		await setRequest(db, { teacherAssignedOn: '2026-09-10', gradesheetsEndedOn: '2026-11-01' });
		await post({ id: 'req-1', course: 'T-RC' });
		expect(await requestOnFile(db)).toMatchObject({
			course: 'T-RC',
			teacherAssignedOn: null,
			gradesheetsEndedOn: null
		});
	});

	it('keeps the teacher-assigned day of a request that never reached Needs CATP', async () => {
		await setRequest(db, { teacherAssignedOn: '2026-09-10' });
		await post({ id: 'req-1', course: 'T-RC' });
		expect(await requestOnFile(db)).toMatchObject({ teacherAssignedOn: '2026-09-10' });
	});

	it('clears the card’s Teacher Assigned in the same write as the course, from Needs CATP', async () => {
		await setRequest(db, { teacherAssignedOn: '2026-09-10', gradesheetsEndedOn: '2026-11-01' });
		await post({ id: 'req-1', course: 'T-RC' });
		expect(writes()[0]).toEqual({
			fields: {
				[COURSE_FIELD]: { id: '10094' },
				[ASSIGNED_FIELD]: null,
				[COMPLETED_FIELD]: null,
				[TEACHER_ASSIGNED_FIELD]: null
			}
		});
	});

	it('empties the card’s Teacher Assigned on the board, and a read-back leaves the day null', async () => {
		const trk = fakeBoard({
			'TRK-1': {
				status: 'Waitlist',
				fields: { [TEACHER_ASSIGNED_FIELD]: '2026-09-10', [ASSIGNED_FIELD]: null }
			}
		});
		vi.stubGlobal('fetch', trk.fetch);
		await setRequest(db, { teacherAssignedOn: '2026-09-10', gradesheetsEndedOn: '2026-11-01' });

		await post({ id: 'req-1', course: 'T-RC' });
		expect(trk.card('TRK-1')?.fields[TEACHER_ASSIGNED_FIELD]).toBeNull();

		await syncEnrollmentIssue(db, { ...ENV }, 'TRK-1', new Date('2026-12-01T09:00:00Z'));
		expect(await requestOnFile(db)).toMatchObject({ course: 'T-RC', teacherAssignedOn: null });
	});

	it('leaves the card’s Teacher Assigned alone from any other stage', async () => {
		await setRequest(db, { teacherAssignedOn: '2026-09-10' });
		await post({ id: 'req-1', course: 'T-RC' });
		expect(JSON.stringify(writes())).not.toContain(TEACHER_ASSIGNED_FIELD);
	});

	it('clears the CIDs held behind the teacher and the examiner', async () => {
		await setRequest(db, { teacherCid: '1000001', reInstructorCid: '1000002' });
		await post({ id: 'req-1', course: 'T-RC' });
		expect(await requestOnFile(db)).toMatchObject({
			course: 'T-RC',
			teacherCid: null,
			reInstructorCid: null
		});
	});

	it('deletes an open lesson draft left from training', async () => {
		await db.insert(lessonDraftsTable).values({
			id: 'draft-1',
			enrollmentId: 'req-1',
			teacherCid: '1000001',
			lessonPlanId: 'plan-x-gc-1',
			location: 'classroom',
			editionUpdatedAt: '2026-10-01T00:00:00Z',
			startedAt: new Date('2026-10-02T00:00:00Z'),
			updatedAt: new Date('2026-10-02T00:00:00Z')
		});
		await post({ id: 'req-1', course: 'T-RC' });
		expect(await db.select().from(lessonDraftsTable)).toEqual([]);
	});

	it('changes nothing when Jira refuses', async () => {
		await setRequest(db, {
			vatusaAssignedOn: '2026-10-01',
			teacherCid: '1000001',
			reInstructorCid: '1000002'
		});
		await db.insert(lessonDraftsTable).values({
			id: 'draft-1',
			enrollmentId: 'req-1',
			teacherCid: '1000001',
			lessonPlanId: 'plan-x-gc-1',
			location: 'classroom',
			editionUpdatedAt: '2026-10-01T00:00:00Z',
			startedAt: new Date('2026-10-02T00:00:00Z'),
			updatedAt: new Date('2026-10-02T00:00:00Z')
		});
		const before = await requestOnFile(db);
		jiraRefuses = true;
		const result = await post({ id: 'req-1', course: 'T-RC' });

		expect(result).toEqual({
			status: 502,
			data: {
				sheetError:
					'Jira would not accept that for TRK-1, so nothing has changed. A training admin can see why on the card.'
			}
		});
		expect(await requestOnFile(db)).toEqual(before);
		expect(await db.select().from(lessonDraftsTable)).toHaveLength(1);
	});

	it('changes the row alone for a request not yet filed', async () => {
		await setRequest(db, { jiraIssueKey: null, vatusaAssignedOn: '2026-10-01' });
		const result = await post({ id: 'req-1', course: 'T-RC' });

		expect(result).toEqual({
			sheetDone:
				'Jo Rivera is now waiting for Terminal Radar Control. Any written-course dates are cleared.'
		});
		expect(calls).toEqual([]);
		expect(await requestOnFile(db)).toMatchObject({ course: 'T-RC', vatusaAssignedOn: null });
	});

	it('refuses a move onto a course they have a second open request for', async () => {
		await seedStudent(db, {
			member: null,
			teacher: null,
			request: { id: 'req-2', jiraIssueKey: 'TRK-2', course: 'T-RC', status: 'in-training' }
		});
		const result = await post({ id: 'req-1', course: 'T-RC' });

		expect(result).toEqual({
			status: 409,
			data: { sheetError: 'They already have an open request for Terminal Radar Control.' }
		});
		expect((await requestOnFile(db)).course).toBe('S-LC');
		expect(calls).toEqual([]);
	});

	it.each<[string, InsertEnrollment['status']]>([
		['closed', 'completed'],
		['at Audit', 'certification-update']
	])('does not count a request that is %s as open', async (_, status) => {
		await seedStudent(db, {
			member: null,
			teacher: null,
			request: { id: 'req-2', jiraIssueKey: 'TRK-2', course: 'T-RC', status }
		});
		const result = await post({ id: 'req-1', course: 'T-RC' });
		expect(result).toEqual({
			sheetDone: 'Jo Rivera is now waiting for Terminal Radar Control.'
		});
	});

	it('says nothing of dates for a different exam when there are none to clear', async () => {
		const result = await post({ id: 'req-1', course: 'T-RC' });
		expect(result).toEqual({ sheetDone: 'Jo Rivera is now waiting for Terminal Radar Control.' });
		expect(writes()[0]).toEqual({
			fields: { [COURSE_FIELD]: { id: '10094' }, [ASSIGNED_FIELD]: null, [COMPLETED_FIELD]: null }
		});
	});

	it('stamps the row with the time the action ran', async () => {
		vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-01T09:00:00Z') });
		await post({ id: 'req-1', course: 'T-RC' });
		expect((await requestOnFile(db)).updatedAt).toEqual(new Date('2026-12-01T09:00:00Z'));
	});

	it.each<[string, Partial<InsertEnrollment>]>([
		['in training', { status: 'in-training', teacher: 'ST' }],
		['at Rating Exam', { status: 'rating-exam' }],
		['at Needs CATP', { status: 'needs-catp' }]
	])('refuses a student %s', async (_, values) => {
		await setRequest(db, values);
		const result = await post({ id: 'req-1', course: 'T-RC' });
		expect(result).toEqual({ status: 409, data: { sheetError: WRONG_STAGE } });
		expect((await requestOnFile(db)).course).toBe('S-LC');
		expect(calls).toEqual([]);
	});

	it('refuses at Audit with Audit’s line', async () => {
		await setRequest(db, { status: 'certification-update' });
		const result = await post({ id: 'req-1', course: 'T-RC' });
		expect(result).toEqual({
			status: 409,
			data: { sheetError: 'This request is at Audit, so it can only be completed.' }
		});
		expect(calls).toEqual([]);
	});

	it.each([
		['no course', ''],
		['a course that does not exist', 'Z-ZZ'],
		['the course they are already on', 'S-LC']
	])('refuses %s', async (_, course) => {
		const result = await post({ id: 'req-1', course });
		expect(result).toEqual({ status: 400, data: { sheetError: 'Choose another course.' } });
		expect(calls).toEqual([]);
	});

	it('turns away staff without training:students:manage', async () => {
		await expect(
			post({ id: 'req-1', course: 'T-RC' }, ['training:teachers:manage'])
		).rejects.toMatchObject({ status: 303, location: '/' });
		expect((await requestOnFile(db)).course).toBe('S-LC');
	});
});
