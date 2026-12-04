import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import type { Database } from '$lib/server/db';
import { testDb } from '$lib/server/test-db';
import { enrollmentsTable, type InsertEnrollment } from '$lib/db/schema/enrollments';
import { shownLines } from '$lib/db/schema/gradesheets';
import { lessonDraftsTable } from '$lib/db/schema/lessons';
import { teachersTable, teacherQualificationsTable } from '$lib/db/schema/teachers';
import { CMS_ENV, fakeCms, fakeEdition, fakeLessonPlan } from '$lib/testing/cms';
import { routeFetch } from '$lib/testing/fetch';
import { IDENTITY_ENV, identityBeside, testSession, type Reply } from '$lib/testing/identity';
import { describeNamedActions } from '$lib/testing/named-actions';
import { seedGradesheet, seedStudent, STUDENT, TEACHER } from '$lib/testing/seed';
import { startAction } from '$lib/lesson-setup';
import { actions, load } from './+page.server';

/**
 * Setting up a lesson, as each reader: its load and Start, on the in-memory
 * D1 with identity and the CMS faked at `fetch`. Every person and edition is
 * made up.
 */

describeNamedActions('/teach/lesson/new', actions, ['start']);

const ENV = { ...IDENTITY_ENV, ...CMS_ENV } as unknown as Partial<Env>;
const COVER = { cid: '1000002', initials: 'OT', firstName: 'Kim', lastName: 'Cover' };
const UNREADABLE = "Lessons can't be started right now: the course can't be read.";

/** X-GC-1 (classroom), X-GC-2 (live or sweatbox, two scenarios, one with two difficulties), the exam. */
const edition = () =>
	fakeEdition({
		modules: [
			{
				id: 'module-x-gc-1',
				title: 'Made-up basics',
				description: '',
				lessonPlans: [
					fakeLessonPlan('X-GC-1', { locations: ['classroom'] }),
					fakeLessonPlan('X-GC-2', {
						locations: ['live', 'sweatbox'],
						scenarios: [
							{ ...fakeLessonPlan('X').scenarios[0], id: 's-calm' },
							{
								...fakeLessonPlan('X').scenarios[0],
								id: 's-busy',
								name: 'A busy evening',
								events: [
									{ ...fakeLessonPlan('X').scenarios[0].events[0], id: 'e1', difficulty: 'easy' },
									{ ...fakeLessonPlan('X').scenarios[0].events[0], id: 'e2', difficulty: 'hard' }
								]
							},
							{ ...fakeLessonPlan('X').scenarios[0], id: 's-gone', retired: true }
						]
					}),
					fakeLessonPlan('X-GC-EX', { isExam: true })
				]
			}
		]
	});

let db: Database;
let cms: ReturnType<typeof fakeCms>;
let users: Record<string, Reply>;

function stubFetch() {
	vi.stubGlobal('fetch', identityBeside(routeFetch(cms), { users }).fetch);
}

beforeEach(async () => {
	db = testDb();
	vi.spyOn(console, 'error').mockImplementation(() => {});
	vi.spyOn(console, 'warn').mockImplementation(() => {});
	cms = fakeCms({ editions: [edition()] });
	const seeded = await seedStudent(db, {
		request: { status: 'in-training', editionId: 'x-gc-v1', editionNumber: 1 }
	});
	// A second teacher on the course, who would be covering.
	const cover = await seedStudent(db, {
		member: null,
		request: null,
		teacher: { cid: COVER.cid, initials: COVER.initials },
		teacherMember: { firstName: COVER.firstName, lastName: COVER.lastName }
	});
	users = { ...seeded.users, ...cover.users };
	stubFetch();
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

const setRequest = (values: Partial<InsertEnrollment>) =>
	db.update(enrollmentsTable).set(values).where(eq(enrollmentsTable.id, 'req-1'));

function event(cid: string, student: string | null = STUDENT.cid, form?: Record<string, string>) {
	const url = new URL('https://training.example.com/teach/lesson/new');
	if (student !== null) url.searchParams.set('student', student);
	const body = new FormData();
	for (const [key, value] of Object.entries(form ?? {})) body.set(key, value);
	return {
		locals: { db, session: testSession({ cid }) },
		url,
		platform: { env: ENV },
		request: new Request(url, { method: 'POST', body })
	};
}

type Loaded = {
	student: { cid: string; name: string; course: string; status: string };
	covering: { name: string } | null;
	unreadable: string | null;
	plans: { id: string; code: string; scenarios: { id: string }[] }[];
	next: string | null;
};

const loadAs = async (cid: string, student?: string | null) =>
	(await load(event(cid, student) as unknown as Parameters<typeof load>[0])) as Loaded;

const startAs = async (cid: string, form: Record<string, string>, student?: string | null) =>
	actions.start(event(cid, student, form) as unknown as Parameters<typeof actions.start>[0]);

/** What a load or Start threw: an error or a redirect. */
const thrown = (run: () => Promise<unknown>) =>
	run().then(
		(value) => ({ returned: value }),
		(err: unknown) => err
	);

const drafts = () => db.select().from(lessonDraftsTable);

describe('/teach/lesson/new load: earlier lessons', () => {
	const loaded = async () =>
		(await loadAs(TEACHER.cid)) as Loaded & { repeats: Record<string, { outstanding: number }> };

	it('has no repeat until a lesson is filed', async () => {
		expect((await loaded()).repeats).toEqual({});
	});

	it('says a plan already taught is a repeat, with the outstanding items it left', async () => {
		const low = { position: 2, number: 2, label: 'Nearly' };
		const [line] = shownLines((await seedGradesheet(db)).lines);
		await seedGradesheet(db, {
			id: 'sheet-2',
			lessonPlanId: 'plan-x-gc-2',
			lines: [{ ...line, taskId: 'plan-x-gc-2-t1', mark: low }]
		});

		expect((await loaded()).repeats).toEqual({
			'plan-x-gc-1': { outstanding: 0 },
			'plan-x-gc-2': { outstanding: 1 }
		});
	});

	it('goes by the latest lesson on a plan, by its start', async () => {
		const [line] = shownLines((await seedGradesheet(db)).lines);
		await seedGradesheet(db, {
			id: 'sheet-0',
			startedAt: new Date('2026-11-01T15:00:00Z'),
			lines: [{ ...line, mark: { position: 1, number: 1, label: 'Not yet' } }]
		});
		expect((await loaded()).repeats).toEqual({ 'plan-x-gc-1': { outstanding: 0 } });
	});

	it('chooses the next kept on the request', async () => {
		await setRequest({ nextLessonPlanId: 'plan-x-gc-2' });
		expect((await loaded()).next).toBe('plan-x-gc-2');
	});

	it('chooses the first plan not passed when the next kept is gone from the edition, or an exam', async () => {
		await setRequest({ nextLessonPlanId: 'plan-gone' });
		expect((await loaded()).next).toBe('plan-x-gc-1');

		await setRequest({
			nextLessonPlanId: 'plan-x-gc-ex',
			lessonPasses: { 'plan-x-gc-1': 'sheet-1' }
		});
		expect((await loaded()).next).toBe('plan-x-gc-2');
	});

	it('chooses the first plan neither passed nor credited by placing, with no next kept', async () => {
		await setRequest({ nextLessonPlanId: null, creditedPlanIds: ['plan-x-gc-1'] });
		expect((await loaded()).next).toBe('plan-x-gc-2');
	});
});

describe('/teach/lesson/new load: who', () => {
	it('opens for the assigned teacher, with every plan, the next chosen, and no cover', async () => {
		const data = await loadAs(TEACHER.cid);

		expect(data.student).toEqual({
			cid: STUDENT.cid,
			key: 'TRK-1',
			name: 'Jo Rivera',
			course: 'S-GC',
			status: 'in-training'
		});
		expect(data.plans.map((p) => p.code)).toEqual(['X-GC-1', 'X-GC-2', 'X-GC-EX']);
		expect(data.plans[1].scenarios.map((s) => s.id)).toEqual(['s-calm', 's-busy']);
		expect(data.next).toBe('plan-x-gc-1');
		expect(data.covering).toBeNull();
		expect(data.unreadable).toBeNull();
	});

	it('opens for another teacher on the course, who is covering the assigned one', async () => {
		const data = await loadAs(COVER.cid);

		expect(data.covering).toEqual({ name: 'Sam Teacher' });
	});

	it('opens for an evaluator on the course, and at Rating Exam', async () => {
		await db
			.update(teacherQualificationsTable)
			.set({ level: 'evaluator' })
			.where(eq(teacherQualificationsTable.cid, COVER.cid));
		await setRequest({ status: 'rating-exam' });

		const data = await loadAs(COVER.cid);

		expect(data.student.status).toBe('rating-exam');
	});

	it.each([
		['a member who is not a teacher', async () => {}, '1000999'],
		['the student', async () => {}, STUDENT.cid],
		[
			'a teacher on leave',
			() => db.update(teachersTable).set({ status: 'loa' }).where(eq(teachersTable.cid, COVER.cid)),
			COVER.cid
		],
		[
			'a teacher removed from the roster',
			() =>
				db
					.update(teachersTable)
					.set({ removedAt: new Date('2026-11-01T00:00:00Z') })
					.where(eq(teachersTable.cid, COVER.cid)),
			COVER.cid
		],
		[
			'a teacher in training on the course',
			() =>
				db
					.update(teacherQualificationsTable)
					.set({ level: 'training' })
					.where(eq(teacherQualificationsTable.cid, COVER.cid)),
			COVER.cid
		],
		[
			'a teacher not qualified on the course',
			() =>
				db.delete(teacherQualificationsTable).where(eq(teacherQualificationsTable.cid, COVER.cid)),
			COVER.cid
		],
		[
			'a teacher for a student who is not on gradesheets',
			() => setRequest({ editionId: null, editionNumber: null }),
			TEACHER.cid
		],
		[
			'a teacher for a student whose gradesheets have ended',
			() => setRequest({ gradesheetsEndedOn: '2026-11-20' }),
			TEACHER.cid
		],
		[
			'a teacher for a student at Needs CATP',
			() => setRequest({ status: 'needs-catp' }),
			TEACHER.cid
		],
		[
			'a teacher for a student on the waitlist',
			() => setRequest({ status: 'waitlist' }),
			TEACHER.cid
		],
		[
			'a teacher for a student who withdrew',
			() => setRequest({ withdrawnAt: new Date('2026-11-20T00:00:00Z') }),
			TEACHER.cid
		]
	])('is a 404 for %s', async (_who, arrange, cid) => {
		await arrange();

		expect(await thrown(() => loadAs(cid))).toMatchObject({
			status: 404,
			body: { message: 'Not found' }
		});
	});

	it('is a 404 for a teacher who is the student', async () => {
		await setRequest({ cid: COVER.cid });

		expect(await thrown(() => loadAs(COVER.cid, COVER.cid))).toMatchObject({ status: 404 });
	});

	it('is a 404 with no student, or one with no request', async () => {
		expect(await thrown(() => loadAs(TEACHER.cid, null))).toMatchObject({ status: 404 });
		expect(await thrown(() => loadAs(TEACHER.cid, '1000555'))).toMatchObject({ status: 404 });
	});

	/** Another open request of the student's, stored ahead of `req-1`. */
	async function otherRequestFirst(values: Partial<InsertEnrollment>) {
		const [own] = await db.select().from(enrollmentsTable).where(eq(enrollmentsTable.id, 'req-1'));
		await db.delete(enrollmentsTable).where(eq(enrollmentsTable.id, 'req-1'));
		await db.insert(enrollmentsTable).values({
			...own,
			id: 'req-0',
			jiraIssueKey: 'TRK-0',
			...values
		});
		await db.insert(enrollmentsTable).values(own);
	}

	it.each<[string, Partial<InsertEnrollment>]>([
		['on a course the teacher may not teach', { course: 'A-LC' }],
		['on the same course with no edition kept', { editionId: null, editionNumber: null }]
	])('opens on the request a lesson can be taught on, past another %s', async (_, values) => {
		await otherRequestFirst(values);

		await thrown(() => startAs(TEACHER.cid, { plan: 'plan-x-gc-1' }));

		expect((await drafts()).map((draft) => draft.enrollmentId)).toEqual(['req-1']);
	});

	it('is a 404 when two requests could each be taught, and says so in the log', async () => {
		await otherRequestFirst({});

		expect(await thrown(() => loadAs(TEACHER.cid))).toMatchObject({ status: 404 });
		expect(console.error).toHaveBeenCalledWith(
			'[training-tools] a student has more than one request a lesson could be taught on',
			JSON.stringify({ cid: STUDENT.cid, requests: ['req-0', 'req-1'] })
		);
	});

	it("is a 503 while identity can't be asked for teachers' initials", async () => {
		users = { ...users, [COVER.cid]: 'down' };
		stubFetch();

		expect(await thrown(() => loadAs(TEACHER.cid))).toMatchObject({
			status: 503,
			body: { message: expect.stringContaining('initials') }
		});
	});
});

describe('/teach/lesson/new load: the edition', () => {
	it("says lessons can't be started while the CMS is down with no copy", async () => {
		cms.fail('down');

		const data = await loadAs(TEACHER.cid);

		expect(data.unreadable).toBe(UNREADABLE);
		expect(data.plans).toEqual([]);
	});

	it('reads the kept copy while the CMS is down', async () => {
		await loadAs(TEACHER.cid);
		cms.fail('down');

		const data = await loadAs(TEACHER.cid);

		expect(data.unreadable).toBeNull();
		expect(data.plans).toHaveLength(3);
	});

	it('reads the edition the student kept, not the current one', async () => {
		cms.publish(
			fakeEdition({
				version: { number: 2 },
				modules: [
					{
						id: 'module-x-gc-1',
						title: 'Made-up basics',
						description: '',
						lessonPlans: [fakeLessonPlan('X-GC-9')]
					}
				]
			})
		);

		const data = await loadAs(TEACHER.cid);

		expect(data.plans.map((p) => p.code)).toEqual(['X-GC-1', 'X-GC-2', 'X-GC-EX']);
	});
});

describe('/teach/lesson/new Start', () => {
	it('makes the draft when posted as the page posts it', async () => {
		// The form's action, resolved against the page's own URL as a browser does.
		const page = new URL(`https://training.example.com/teach/lesson/new?student=${STUDENT.cid}`);
		const url = new URL(startAction(STUDENT.cid), page);
		// SvelteKit picks the named action by the query key that starts with "/".
		expect([...url.searchParams.keys()].find((key) => key.startsWith('/'))).toBe('/start');

		const body = new FormData();
		body.set('plan', 'plan-x-gc-1');
		body.set('location', 'classroom');
		const result = await thrown(async () =>
			actions.start({
				locals: { db, session: testSession({ cid: TEACHER.cid }) },
				url,
				platform: { env: ENV },
				request: new Request(url, { method: 'POST', body })
			} as unknown as Parameters<typeof actions.start>[0])
		);

		const [draft] = await drafts();
		expect(result).toMatchObject({ status: 303, location: `/teach/lesson/${draft?.id}` });
	});

	it('makes the draft and opens it', async () => {
		const before = Date.now();
		const result = await thrown(() =>
			startAs(TEACHER.cid, {
				plan: 'plan-x-gc-2',
				location: 'sweatbox',
				scenario: 's-busy',
				difficulty: 'hard'
			})
		);

		const [draft] = await drafts();
		expect(result).toMatchObject({ status: 303, location: `/teach/lesson/${draft.id}` });
		expect(draft).toMatchObject({
			enrollmentId: 'req-1',
			teacherCid: TEACHER.cid,
			lessonPlanId: 'plan-x-gc-2',
			location: 'sweatbox',
			scenarioId: 's-busy',
			difficulty: 'hard',
			editionUpdatedAt: '2026-10-01T12:00:00.000Z',
			revision: 0,
			content: { outline: {}, grades: { marks: {}, reasons: {}, comments: {} } }
		});
		// Kept so the lesson can say what an edit to the edition changes.
		expect(draft.planAsStarted?.plan.code).toBe('X-GC-2');
		expect(draft.planAsStarted?.scale?.points).toHaveLength(4);
		expect(draft.startedAt.getTime()).toBeGreaterThanOrEqual(before);
	});

	it('goes to the open draft on a second Start, and the load goes there too', async () => {
		await thrown(() => startAs(TEACHER.cid, { plan: 'plan-x-gc-1' }));
		const [draft] = await drafts();

		const again = await thrown(() =>
			startAs(TEACHER.cid, { plan: 'plan-x-gc-2', location: 'live' })
		);
		const opened = await thrown(() => loadAs(TEACHER.cid));

		expect(again).toMatchObject({ status: 303, location: `/teach/lesson/${draft.id}` });
		expect(opened).toMatchObject({ status: 303, location: `/teach/lesson/${draft.id}` });
		expect(await drafts()).toEqual([draft]);
	});

	it('keeps one draft for two Starts at once', async () => {
		const both = await Promise.all([
			thrown(() => startAs(TEACHER.cid, { plan: 'plan-x-gc-1' })),
			thrown(() => startAs(TEACHER.cid, { plan: 'plan-x-gc-1' }))
		]);

		const rows = await drafts();
		expect(rows).toHaveLength(1);
		for (const result of both) {
			expect(result).toMatchObject({ status: 303, location: `/teach/lesson/${rows[0].id}` });
		}
	});

	it('lets two teachers each have a draft for the same student', async () => {
		await thrown(() => startAs(TEACHER.cid, { plan: 'plan-x-gc-1' }));
		await thrown(() => startAs(COVER.cid, { plan: 'plan-x-gc-1' }));

		expect((await drafts()).map((d) => d.teacherCid).sort()).toEqual([TEACHER.cid, COVER.cid]);
	});

	it('refuses a setup with something missing, and saves nothing', async () => {
		const result = await startAs(TEACHER.cid, { plan: 'plan-x-gc-2', location: 'sweatbox' });

		expect(result).toMatchObject({
			status: 400,
			data: { problems: { scenario: 'Choose a scenario.' } }
		});
		expect(await drafts()).toEqual([]);
	});

	it('refuses while the CMS is down with no copy, and saves nothing', async () => {
		cms.fail('down');

		const result = await startAs(TEACHER.cid, { plan: 'plan-x-gc-1' });

		expect(result).toMatchObject({ status: 503, data: { error: UNREADABLE } });
		expect(await drafts()).toEqual([]);
	});

	it('is a 404 for a teacher who may not teach the student, and saves nothing', async () => {
		await setRequest({ gradesheetsEndedOn: '2026-11-20' });

		expect(await thrown(() => startAs(TEACHER.cid, { plan: 'plan-x-gc-1' }))).toMatchObject({
			status: 404
		});
		expect(await drafts()).toEqual([]);
	});
});
