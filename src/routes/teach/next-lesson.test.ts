import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database } from '$lib/server/db';
import { testDb } from '$lib/server/test-db';
import type { InsertEnrollment } from '$lib/db/schema/enrollments';
import { RESULT_WORDS } from '$lib/lesson-result';
import type { LessonResult } from '$lib/passing';
import { NOT_YOURS } from '$lib/server/enrollments/completion';
import { CMS_ENV, fakeCms } from '$lib/testing/cms';
import { routeFetch } from '$lib/testing/fetch';
import { IDENTITY_ENV, identityBeside, testSession, type Reply } from '$lib/testing/identity';
import { formEvent, loadEvent } from '$lib/testing/event';
import {
	COVER,
	requestOnFile,
	seedCover,
	seedGradesheet,
	seedStudent,
	setRequest,
	STUDENT,
	TEACHER
} from '$lib/testing/seed';
import { actions, load } from './+page.server';

/**
 * `/teach`'s Change next lesson and Mark training complete on a gradesheet
 * student's row, and the posting of Change next lesson, on the in-memory D1
 * with identity and the CMS faked at `fetch`. Every person is made up.
 */

const ENV = { ...IDENTITY_ENV, ...CMS_ENV } as unknown as Partial<Env>;

let db: Database;
let users: Record<string, Reply>;
let cms: ReturnType<typeof fakeCms>;

beforeEach(async () => {
	db = testDb();
	const seeded = await seedStudent(db, {
		request: { status: 'in-training', editionId: 'x-gc-v1', editionNumber: 1 }
	});
	const cover = await seedCover(db);
	users = { ...seeded.users, ...cover.users };
	cms = fakeCms();
	vi.stubGlobal('fetch', identityBeside(routeFetch(cms), { users }).fetch);
});

const nextOnFile = async () => (await requestOnFile(db)).nextLessonPlanId;

/** A POST to `?/changeNext` by the teacher with this CID. */
function post(cid: string, fields: Record<string, string>) {
	return formEvent<Parameters<typeof actions.changeNext>[0]>(fields, {
		db,
		session: testSession({ cid, name: 'Sam Teacher' }),
		env: ENV,
		url: 'https://training.test/teach?/changeNext'
	});
}

type Row = {
	cid: string;
	offer: { changeNext: boolean; completeTraining: string[] | null };
	next: { code: string; title: string; repeat: boolean } | null;
	last: { id: string; code: string; on: Date; result: string } | null;
	choices: { id: string; code: string; title: string }[];
	unreadable: boolean;
};

async function rowFor(cid = STUDENT.cid): Promise<Row | undefined> {
	const data = (await load(
		loadEvent({ db, session: testSession({ cid: TEACHER.cid }), env: ENV })
	)) as unknown as { students: Row[] };
	return data.students.find((row) => row.cid === cid);
}

describe('/teach: a gradesheet student’s row', () => {
	it('offers Change next lesson, every lesson plan but the exam, and no end, midway', async () => {
		const row = await rowFor();
		expect(row?.offer).toMatchObject({ changeNext: true, completeTraining: null });
		expect(row?.next).toMatchObject({ code: 'X-GC-1', title: 'Made-up lesson X-GC-1' });
		expect(row?.choices).toEqual([
			{ id: 'plan-x-gc-1', code: 'X-GC-1', title: 'Made-up lesson X-GC-1' },
			{ id: 'plan-x-gc-2', code: 'X-GC-2', title: 'Made-up lesson X-GC-2' }
		]);
	});

	it('shows the last lesson filed, passed or not passed, as its gradesheet keeps it', async () => {
		await seedGradesheet(db);
		expect((await rowFor())?.last).toEqual({
			id: 'sheet-1',
			code: 'X-GC-1',
			on: new Date('2026-11-10T15:00:00Z'),
			result: 'passed'
		});

		await seedGradesheet(db, {
			id: 'sheet-2',
			lessonPlanId: 'plan-x-gc-2',
			planCode: 'X-GC-2',
			planTitle: 'Made-up lesson X-GC-2',
			startedAt: new Date('2026-11-12T15:00:00Z'),
			filedAt: new Date('2026-11-12T16:00:00Z'),
			result: 'not-passed'
		});
		expect((await rowFor())?.last).toEqual({
			id: 'sheet-2',
			code: 'X-GC-2',
			on: new Date('2026-11-12T15:00:00Z'),
			result: 'not-passed'
		});
	});

	it('words an incomplete last lesson as incomplete', async () => {
		await seedGradesheet(db, { result: 'incomplete' });
		const last = (await rowFor())?.last;
		expect(last).toMatchObject({ id: 'sheet-1', result: 'incomplete' });
		expect(RESULT_WORDS[last!.result as LessonResult]).toBe('incomplete');
	});

	it('shows the next the last filing chose', async () => {
		await setRequest(db, { nextLessonPlanId: 'plan-x-gc-2' });
		expect((await rowFor())?.next).toMatchObject({ code: 'X-GC-2' });
	});

	it('offers Mark training complete, and no next to change, once every lesson plan is passed', async () => {
		await setRequest(db, { lessonPasses: { 'plan-x-gc-1': 'sheet-1', 'plan-x-gc-2': 'sheet-2' } });
		const row = await rowFor();
		expect(row?.offer).toMatchObject({ changeNext: false, completeTraining: ['rating-exam'] });
		expect(row?.next).toBeNull();
	});

	it('offers neither while the edition can’t be read, and says so', async () => {
		cms.fail('down');
		const row = await rowFor();
		expect(row?.offer).toMatchObject({ changeNext: false, completeTraining: null });
		expect(row?.unreadable).toBe(true);
	});

	it('keeps today’s row for a student without gradesheets: Mark training complete, no next', async () => {
		await setRequest(db, { editionId: null, editionNumber: null });
		const row = await rowFor();
		expect(row?.offer).toMatchObject({ changeNext: false, completeTraining: ['rating-exam'] });
		expect(row?.next).toBeNull();
		expect(row?.choices).toEqual([]);
		expect(cms.calls.filter((call) => call.read === 'edition')).toEqual([]);
	});
});

describe('/teach ?/changeNext', () => {
	it('sets the student’s next lesson, which they see, and says so', async () => {
		const result = await actions.changeNext(
			post(TEACHER.cid, { id: 'req-1', plan: 'plan-x-gc-2' })
		);
		expect(result).toEqual({
			flowDone:
				'Jo Rivera’s next lesson is X-GC-2 Made-up lesson X-GC-2. They see it on their page.'
		});
		expect(await nextOnFile()).toBe('plan-x-gc-2');
		expect((await rowFor())?.next).toMatchObject({ code: 'X-GC-2' });
	});

	it('takes the last save, whoever set the next before', async () => {
		await setRequest(db, { nextLessonPlanId: 'plan-x-gc-2' });
		await actions.changeNext(post(TEACHER.cid, { id: 'req-1', plan: 'plan-x-gc-1' }));
		expect(await nextOnFile()).toBe('plan-x-gc-1');
	});

	it.each([
		['the exam', 'plan-x-gc-ex'],
		['a plan not in the edition', 'plan-x-gc-9'],
		['no plan', '']
	])('refuses %s as not offered', async (_, plan) => {
		const result = await actions.changeNext(post(TEACHER.cid, { id: 'req-1', plan }));
		expect(result).toMatchObject({ status: 400, data: { flowError: NOT_YOURS } });
		expect(await nextOnFile()).toBeNull();
	});

	it('refuses a teacher covering', async () => {
		const result = await actions.changeNext(post(COVER.cid, { id: 'req-1', plan: 'plan-x-gc-2' }));
		expect(result).toMatchObject({ status: 403, data: { flowError: NOT_YOURS } });
		expect(await nextOnFile()).toBeNull();
	});

	it.each<[string, Partial<InsertEnrollment>]>([
		['at Rating Exam', { status: 'rating-exam' }],
		['whose gradesheets have ended', { gradesheetsEndedOn: '2026-11-01' }],
		['without gradesheets', { editionId: null, editionNumber: null }],
		[
			'with every lesson plan passed',
			{ lessonPasses: { 'plan-x-gc-1': 's1', 'plan-x-gc-2': 's2' } }
		]
	])('refuses the assigned teacher for a student %s', async (_, values) => {
		await setRequest(db, values);
		const result = await actions.changeNext(
			post(TEACHER.cid, { id: 'req-1', plan: 'plan-x-gc-2' })
		);
		expect(result).toMatchObject({ status: 403, data: { flowError: NOT_YOURS } });
		expect(await nextOnFile()).toBeNull();
	});

	it('refuses with the CMS’s line while the edition can’t be read', async () => {
		cms.fail('down');
		const result = await actions.changeNext(
			post(TEACHER.cid, { id: 'req-1', plan: 'plan-x-gc-2' })
		);
		expect(result).toMatchObject({
			status: 503,
			data: { flowError: "The CMS can't be read right now. Try again." }
		});
		expect(await nextOnFile()).toBeNull();
	});

	it('says a request that is gone is gone', async () => {
		const result = await actions.changeNext(
			post(TEACHER.cid, { id: 'req-9', plan: 'plan-x-gc-2' })
		);
		expect(result).toMatchObject({
			status: 404,
			data: { flowError: 'That request is no longer open. Reload the page.' }
		});
	});

	it('refuses everything while the teacher’s initials can’t be read', async () => {
		users[TEACHER.cid] = 'down';
		const result = await actions.changeNext(
			post(TEACHER.cid, { id: 'req-1', plan: 'plan-x-gc-2' })
		);
		expect(result).toMatchObject({ status: 503 });
		expect(await nextOnFile()).toBeNull();
	});
});

describe('/teach, a pair two active teachers hold', () => {
	/** On the teacher roster long before the seeded teacher, and holding their pair too. */
	const OLDER = '1000009';

	beforeEach(async () => {
		const older = await seedStudent(db, {
			member: null,
			request: null,
			teacher: {
				cid: OLDER,
				initials: TEACHER.initials,
				joinedAt: new Date('2020-01-01T00:00:00Z')
			},
			teacherMember: { firstName: 'Lee', lastName: 'Older' }
		});
		Object.assign(users, older.users);
	});

	/** The CIDs of the students `/teach` lists as this teacher's own. */
	async function ownStudents(viewer: string): Promise<string[]> {
		const data = (await load(
			loadEvent({ db, session: testSession({ cid: viewer }), env: ENV })
		)) as unknown as { students: Row[] };
		return data.students.map((row) => row.cid);
	}

	it('lists the student for the teacher whose CID the request holds, not the older one', async () => {
		await setRequest(db, { teacherCid: TEACHER.cid });

		expect(await ownStudents(OLDER)).toEqual([]);
		expect(await ownStudents(TEACHER.cid)).toEqual([STUDENT.cid]);
	});

	it('?/changeNext: refuses the older teacher, and lets the held one through', async () => {
		await setRequest(db, { teacherCid: TEACHER.cid });

		const refused = await actions.changeNext(post(OLDER, { id: 'req-1', plan: 'plan-x-gc-2' }));
		expect(refused).toMatchObject({ status: 403, data: { flowError: NOT_YOURS } });
		expect(await nextOnFile()).toBeNull();

		const result = await actions.changeNext(
			post(TEACHER.cid, { id: 'req-1', plan: 'plan-x-gc-2' })
		);
		expect(result).toHaveProperty('flowDone');
		expect(await nextOnFile()).toBe('plan-x-gc-2');
	});

	it('goes by initials where the request holds no CID: the older teacher’s, as before', async () => {
		expect(await ownStudents(OLDER)).toEqual([STUDENT.cid]);
		expect(await ownStudents(TEACHER.cid)).toEqual([]);

		const refused = await actions.changeNext(
			post(TEACHER.cid, { id: 'req-1', plan: 'plan-x-gc-2' })
		);
		expect(refused).toMatchObject({ status: 403, data: { flowError: NOT_YOURS } });
		expect(
			await actions.changeNext(post(OLDER, { id: 'req-1', plan: 'plan-x-gc-2' }))
		).toHaveProperty('flowDone');
	});
});
