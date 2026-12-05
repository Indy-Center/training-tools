import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import type { Database } from '$lib/server/db';
import { enrollmentsTable, type Enrollment } from '$lib/db/schema/enrollments';
import { identityReads } from '$lib/server/teachers';
import { testDb } from '$lib/server/test-db';
import { routeFetch } from '$lib/testing/fetch';
import { IDENTITY_ENV, identityBeside, testSession } from '$lib/testing/identity';
import { JIRA_ENV, fakeBoard } from '$lib/testing/jira';
import { fakeLarry } from '$lib/testing/larry';
import { NEWER_TEACHER, STUDENT, TEACHER, seedGradesheet, seedSharedPair } from '$lib/testing/seed';
import { saveAvailability } from './enrollments/availability';
import { tellCoverReport } from './enrollments/cover-report';
import { ownRequestPeople } from './enrollments/own-request';
import { getLeftTheRoster, getWaitlistSheet } from './enrollments/waitlist';
import { tellGradesheetSaved } from '$lib/server/lessons/told';
import { readStudentPage } from './student-page';

/**
 * Two active teachers hold one pair of initials and the request holds the
 * newer one's CID: who a request's teacher or examiner is shown or told as is
 * that teacher's. Where the request holds no CID, the pair's first holder, as
 * the value alone has always read it.
 */

const OLDER = `${TEACHER.firstName} ${TEACHER.lastName}`;
const NEWER = `${NEWER_TEACHER.firstName} ${NEWER_TEACHER.lastName}`;

let db: Database;
let env: Partial<Env>;
let larry: ReturnType<typeof fakeLarry>;

beforeEach(() => {
	db = testDb();
	larry = fakeLarry();
	env = { ...JIRA_ENV, ...IDENTITY_ENV, LARRY: larry.binding } as unknown as Partial<Env>;
	vi.spyOn(console, 'error').mockImplementation(() => {});
	vi.spyOn(console, 'warn').mockImplementation(() => {});
	vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

/** The pair, a request holding `held` (the newer one's CID unless given), identity and TRK faked. */
async function setUp(held: string | null = NEWER_TEACHER.cid, request = {}) {
	const { users } = await seedSharedPair(db, { teacherCid: held, ...request });
	const trk = fakeBoard({ 'TRK-1': { status: 'In Training' } });
	vi.stubGlobal('fetch', identityBeside(routeFetch(trk), { users }).fetch);
	return { reads: identityReads(env) };
}

const row = async (): Promise<Enrollment> =>
	(await db.query.enrollmentsTable.findFirst({ where: eq(enrollmentsTable.id, 'req-1') }))!;

const toldCids = () => larry.direct.map((message) => (message as { cid: string }).cid);

describe('told: the teacher the request holds', () => {
	it.each([
		['the newer one’s CID', NEWER_TEACHER.cid, NEWER_TEACHER.cid],
		['no CID, the value', null, TEACHER.cid]
	])('tells of an availability edit by %s', async (_, held, expected) => {
		const { reads } = await setUp(held);

		const result = await saveAvailability(
			db,
			env,
			await row(),
			'Weekends',
			{ kind: 'student' },
			reads
		);

		expect(result).toMatchObject({ ok: true, told: expected === TEACHER.cid ? OLDER : NEWER });
		expect(toldCids()).toEqual([expected]);
	});

	it.each([
		['the newer one’s CID', NEWER_TEACHER.cid, NEWER_TEACHER.cid],
		['no CID, the value', null, TEACHER.cid]
	])('tells of a cover’s report by %s', async (_, held, expected) => {
		const { reads } = await setUp(held);

		await tellCoverReport(db, env, reads, await row(), {
			coverName: 'Alex Cover',
			start: new Date('2026-11-10T15:00:00Z'),
			position: 'ZID_GND'
		});

		expect(toldCids()).toEqual([expected]);
	});

	it.each([
		['the newer one’s CID', NEWER_TEACHER.cid, NEWER_TEACHER.cid],
		['no CID, the value', null, TEACHER.cid]
	])('tells of a filed lesson by %s', async (_, held, expected) => {
		const { reads } = await setUp(held);
		const sheet = await seedGradesheet(db, { teacherCid: '1000300' });

		const told = await tellGradesheetSaved(db, env, reads, sheet as never, await row());

		expect(told.assignedTeacher).not.toBeNull();
		expect(toldCids()).toEqual([expected]);
	});

	it('tells nobody of a lesson the held teacher filed themselves, though the older holder did not', async () => {
		const { reads } = await setUp(NEWER_TEACHER.cid);
		const sheet = await seedGradesheet(db, { teacherCid: NEWER_TEACHER.cid });

		const told = await tellGradesheetSaved(db, env, reads, sheet as never, await row());

		expect(told.assignedTeacher).toBeNull();
		expect(toldCids()).toEqual([]);
	});
});

describe('shown: the teacher and examiner the request holds', () => {
	const examiner = { reInstructor: TEACHER.initials, reInstructorCid: NEWER_TEACHER.cid };

	it('names the held ones on the waitlist sheet', async () => {
		const { reads } = await setUp(NEWER_TEACHER.cid, examiner);

		const [sheetRow] = await getWaitlistSheet(db, reads);

		expect(sheetRow.teacher).toContain(NEWER);
		expect(sheetRow.teacherCid).toBe(NEWER_TEACHER.cid);
		expect(sheetRow.examiner).toContain(NEWER);
	});

	it('names the pair’s first holder on the waitlist sheet where no CID is held', async () => {
		const { reads } = await setUp(null, { reInstructor: TEACHER.initials });

		const [sheetRow] = await getWaitlistSheet(db, reads);

		expect(sheetRow.teacher).toContain(OLDER);
		expect(sheetRow.teacherCid).toBe(TEACHER.cid);
		expect(sheetRow.examiner).toContain(OLDER);
	});

	it('names the held teacher on the left-the-roster group', async () => {
		const { reads } = await setUp(NEWER_TEACHER.cid);
		await db
			.update(enrollmentsTable)
			.set({
				rosterRemovedAt: new Date('2026-10-20T12:00:00Z'),
				rosterRemovedFrom: 'in-training',
				leftHomeAt: new Date('2026-10-17T12:00:00Z'),
				restoreBy: new Date('2026-11-17T12:00:00Z')
			})
			.where(eq(enrollmentsTable.id, 'req-1'));

		const [left] = await getLeftTheRoster(db, reads);

		expect(left.teacher).toContain(NEWER);
	});

	it('names the held teacher and examiner to the student', async () => {
		const { reads } = await setUp(NEWER_TEACHER.cid, { ...examiner, status: 'rating-exam' });

		const people = await ownRequestPeople(undefined, db, reads, await row());

		expect(people.teacher).toMatchObject({ name: NEWER });
		expect(people.examiner).toMatchObject({ name: NEWER });
	});

	it('names the pair’s first holder to the student where no CID is held', async () => {
		const { reads } = await setUp(null, {
			reInstructor: TEACHER.initials,
			reInstructorCid: null,
			status: 'rating-exam'
		});

		const people = await ownRequestPeople(undefined, db, reads, await row());

		expect(people.teacher).toMatchObject({ name: OLDER });
		expect(people.examiner).toMatchObject({ name: OLDER });
	});

	it.each([
		['the held teacher', NEWER_TEACHER.cid, NEWER],
		['the pair’s first holder where no CID is held', null, OLDER]
	])('names %s on the student page', async (_, held, expected) => {
		const { reads } = await setUp(held);

		const data = await readStudentPage(
			db,
			reads,
			testSession({ cid: '2000088' }, ['training:admin']),
			STUDENT.cid
		);

		expect(data?.enrollments).toMatchObject([{ teacher: expected }]);
	});
});
