import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import type { Database } from '$lib/server/db';
import { testDb } from '$lib/server/test-db';
import { enrollmentsTable, type InsertEnrollment } from '$lib/db/schema/enrollments';
import { teacherQualificationsTable } from '$lib/db/schema/teachers';
import { NOT_YOURS } from '$lib/server/enrollments/completion';
import { startDraft } from '$lib/server/lessons/drafts';
import { CMS_ENV, fakeCms } from '$lib/testing/cms';
import { routeFetch } from '$lib/testing/fetch';
import { IDENTITY_ENV, identityBeside, testSession, type Reply } from '$lib/testing/identity';
import { seedStudent, STUDENT, TEACHER } from '$lib/testing/seed';
import { actions, load } from './+page.server';

/**
 * `/teach/students`, Teach another student: who it lists for a teacher, and
 * what each row offers, on the in-memory D1 with identity and the CMS faked at
 * `fetch`. Every person is made up.
 */

const ENV = { ...IDENTITY_ENV, ...CMS_ENV } as unknown as Partial<Env>;
const NOW = new Date('2026-11-20T15:00:00Z');
/** A teacher qualified on the course, who is not the student's own. */
const COVER = { cid: '1000002', initials: 'CV' };

let db: Database;
let users: Record<string, Reply>;
let cms: ReturnType<typeof fakeCms>;

beforeEach(async () => {
	db = testDb();
	vi.spyOn(console, 'error').mockImplementation(() => {});
	vi.spyOn(console, 'warn').mockImplementation(() => {});
	const seeded = await seedStudent(db, {
		request: { status: 'in-training', editionId: 'x-gc-v1', editionNumber: 1 }
	});
	const cover = await seedStudent(db, {
		member: null,
		request: null,
		teacher: { cid: COVER.cid, initials: COVER.initials },
		teacherMember: { firstName: 'Kim', lastName: 'Cover' }
	});
	users = { ...seeded.users, ...cover.users };
	cms = fakeCms();
	vi.stubGlobal('fetch', identityBeside(routeFetch(cms), { users }).fetch);
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

const setRequest = (values: Partial<InsertEnrollment>) =>
	db.update(enrollmentsTable).set(values).where(eq(enrollmentsTable.id, 'req-1'));

type Row = {
	enrollmentId: string;
	cid: string;
	name: string;
	status: string;
	taughtBy: string | null;
	next: { code: string; title: string } | null;
	unreadable: boolean;
	offer: Record<string, unknown>;
};

async function listFor(cid = COVER.cid, roles: string[] = []): Promise<Row[]> {
	const data = (await load({
		locals: { db, session: testSession({ cid }, roles) },
		platform: { env: ENV }
	} as unknown as Parameters<typeof load>[0])) as unknown as { students: Row[] };
	return data.students;
}

const OFFERED_A_COVER = {
	teach: true,
	resume: null,
	changeNext: false,
	report: true,
	completeTraining: null,
	claim: false,
	claimRefused: null,
	result: false,
	release: false,
	evaluation: false
};

describe('/teach/students: who Teach another student lists', () => {
	it('lists another teacher’s gradesheet student, with their next and what the module offers', async () => {
		expect(await listFor()).toEqual([
			{
				enrollmentId: 'req-1',
				cid: STUDENT.cid,
				name: 'Jo Rivera',
				course: 'S-GC',
				status: 'in-training',
				availability: null,
				key: 'TRK-1',
				taughtBy: TEACHER.initials,
				next: { code: 'X-GC-1', title: 'Made-up lesson X-GC-1' },
				unreadable: false,
				offer: OFFERED_A_COVER
			}
		]);
	});

	it('lists a student at Rating Exam, with no next', async () => {
		await setRequest({ status: 'rating-exam' });
		expect(await listFor()).toMatchObject([
			{ cid: STUDENT.cid, status: 'rating-exam', next: null, offer: { teach: true } }
		]);
	});

	it('lists a student at Needs CATP, with no next and no lesson to teach', async () => {
		await setRequest({ status: 'needs-catp', gradesheetsEndedOn: '2026-11-15' });
		expect(await listFor()).toMatchObject([
			{
				cid: STUDENT.cid,
				status: 'needs-catp',
				taughtBy: TEACHER.initials,
				next: null,
				offer: { teach: false, report: true }
			}
		]);
	});

	it('does not list a Needs CATP student to their own teacher, or one without gradesheets', async () => {
		await setRequest({ status: 'needs-catp', gradesheetsEndedOn: '2026-11-15' });
		expect(await listFor(TEACHER.cid)).toEqual([]);
		await setRequest({ editionId: null, editionNumber: null });
		expect(await listFor()).toEqual([]);
	});

	it('never lists the teacher’s own students, nor themselves', async () => {
		expect(await listFor(TEACHER.cid)).toEqual([]);
		await setRequest({ cid: COVER.cid });
		expect(await listFor()).toEqual([]);
	});

	it('leaves out students without gradesheets, with them ended, or past or before In Training', async () => {
		const cases: [string, Partial<InsertEnrollment>][] = [
			['no gradesheets', { editionId: null, editionNumber: null }],
			['gradesheets ended', { gradesheetsEndedOn: '2026-11-15' }],
			['waitlist', { status: 'waitlist' }],
			['completed', { status: 'completed' }]
		];
		for (const [name, values] of cases) {
			await setRequest({
				status: 'in-training',
				editionId: 'x-gc-v1',
				editionNumber: 1,
				gradesheetsEndedOn: null,
				...values
			});
			expect(await listFor(), name).toEqual([]);
		}
	});

	it('leaves out a course the teacher may not teach', async () => {
		await db
			.delete(teacherQualificationsTable)
			.where(eq(teacherQualificationsTable.cid, COVER.cid));
		expect(await listFor()).toEqual([]);
	});

	it('lists them by name', async () => {
		await seedStudent(db, {
			member: { cid: '1000101', firstName: 'Ada', lastName: 'Byrne' },
			request: {
				id: 'req-2',
				cid: '1000101',
				jiraIssueKey: 'TRK-2',
				editionId: 'x-gc-v1',
				editionNumber: 1
			}
		});
		expect((await listFor()).map((row) => row.name)).toEqual(['Ada Byrne', 'Jo Rivera']);
	});

	it('says so for a row whose edition can’t be read', async () => {
		cms.fail('down');
		expect(await listFor()).toMatchObject([{ next: null, unreadable: true }]);
	});

	it('offers Resume for a lesson the teacher has open with the student, instead of Teach', async () => {
		const { draft } = await startDraft(
			db,
			{
				enrollmentId: 'req-1',
				teacherCid: COVER.cid,
				setup: { planId: 'plan-x-gc-2', location: 'classroom', scenarioId: null, difficulty: null },
				editionUpdatedAt: '2026-11-01T00:00:00.000Z',
				planAsStarted: { plan: { code: 'X-GC-2' } as never, scale: null, defaultMinimum: null }
			},
			NOW
		);
		expect((await listFor())[0].offer).toEqual({
			...OFFERED_A_COVER,
			teach: false,
			resume: { id: draft.id, code: 'X-GC-2' }
		});
	});

	it('sends someone not on the teacher roster where /teach does', async () => {
		await expect(listFor('1000900')).rejects.toMatchObject({ status: 303, location: '/' });
		await expect(listFor('1000900', ['training:teachers:manage'])).rejects.toMatchObject({
			status: 303,
			location: '/teachers'
		});
	});
});

describe('/teach/students actions', () => {
	it('carries out the module’s actions, refusing what wasn’t offered', async () => {
		const body = new FormData();
		body.set('id', 'req-1');
		const result = await actions.claimExam({
			locals: { db, session: testSession({ cid: COVER.cid, name: 'Kim Cover' }) },
			request: new Request('https://training.test/teach/students?/claimExam', {
				method: 'POST',
				body
			}),
			platform: { env: ENV }
		} as unknown as Parameters<typeof actions.claimExam>[0]);
		expect(result).toMatchObject({ status: 403, data: { flowError: NOT_YOURS } });
	});
});
