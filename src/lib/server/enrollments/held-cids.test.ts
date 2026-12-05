import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database } from '$lib/server/db';
import { testDb } from '$lib/server/test-db';
import { enrollmentsTable } from '$lib/db/schema/enrollments';
import { teachersTable } from '$lib/db/schema/teachers';
import { RE_INSTRUCTOR_FIELD, TEACHER_FIELD } from '$lib/server/jira/status';
import { routeFetch } from '$lib/testing/fetch';
import { IDENTITY_ENV, identityBeside, usersWithInitials } from '$lib/testing/identity';
import { fakeBoard, JIRA_ENV } from '$lib/testing/jira';
import { clearReturnedExaminers } from './completion';

const ENV = { ...JIRA_ENV, ...IDENTITY_ENV } as unknown as Partial<Env>;

/** Two on the teacher roster: the student's teacher, and the examiner who claimed the exam. */
const TEACHER = '1000021';
const EXAMINER = '1000022';

let db: Database;

beforeEach(async () => {
	db = testDb();
	vi.spyOn(console, 'error').mockImplementation(() => {});
	vi.spyOn(console, 'log').mockImplementation(() => {});
	await db.insert(teachersTable).values([
		{ cid: TEACHER, roles: ['MTR'] },
		{ cid: EXAMINER, roles: ['INS'] }
	]);
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe('clearReturnedExaminers and the CID held behind the examiner', () => {
	it('clears the claimant’s CID with the name, and keeps the teacher’s', async () => {
		await db.insert(enrollmentsTable).values({
			id: 'e1',
			cid: '1000001',
			course: 'S-GC',
			status: 'in-training',
			submittedName: 'Jo Rivera',
			jiraIssueKey: 'TRK-1',
			teacher: 'TE',
			teacherCid: TEACHER,
			reInstructor: 'EX',
			reInstructorCid: EXAMINER
		});
		const trk = fakeBoard({
			'TRK-1': {
				status: 'In Training',
				fields: { [TEACHER_FIELD]: { value: 'TE' }, [RE_INSTRUCTOR_FIELD]: { value: 'EX' } }
			}
		});
		const users = usersWithInitials({ [TEACHER]: 'TE', [EXAMINER]: 'EX' });
		vi.stubGlobal('fetch', identityBeside(routeFetch(trk), { users }).fetch);

		expect(await clearReturnedExaminers(db, ENV)).toEqual({ pending: 1, cleared: 1 });

		expect(await db.query.enrollmentsTable.findFirst()).toMatchObject({
			teacher: 'TE',
			teacherCid: TEACHER,
			reInstructor: null,
			reInstructorCid: null
		});
	});
});
