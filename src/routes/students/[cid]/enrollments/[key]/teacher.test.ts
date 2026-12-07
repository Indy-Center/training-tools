import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import type { Database } from '$lib/server/db';
import { testDb } from '$lib/server/test-db';
import { enrollmentsTable, type InsertEnrollment } from '$lib/db/schema/enrollments';
import { gradesheetsTable } from '$lib/db/schema/gradesheets';
import { teacherQualificationsTable, teachersTable } from '$lib/db/schema/teachers';
import { saveShares } from '$lib/server/enrollments/training-share';
import { NOT_YOURS } from '$lib/server/enrollments/completion';
import { STANDING_BADGE } from '$lib/lesson-result';
import type { PlanStanding } from '$lib/passing';
import { startDraft } from '$lib/server/lessons/drafts';
import { CMS_ENV, fakeCms } from '$lib/testing/cms';
import { routeFetch } from '$lib/testing/fetch';
import { IDENTITY_ENV, identityBeside, testSession, type Reply } from '$lib/testing/identity';
import { JIRA_ENV, fakeBoard } from '$lib/testing/jira';
import { STUDENT, TEACHER, seedGradesheet, seedStudent } from '$lib/testing/seed';
import { fakeVatusaRecords } from '$lib/testing/vatusa';
import { actions, load } from './+page.server';
import { load as loadRecords } from './records/+page.server';
import { load as loadReport } from './report/+page.server';

/**
 * `/students/[cid]/enrollments/[key]` as a teacher sees it: who may open it,
 * what it shows them of a gradesheet student, and `/teach`'s actions from
 * here. In-memory D1; identity, Jira, VATUSA and the CMS faked at `fetch`.
 * Every person, key and record is made up.
 */

const ENV = {
	...JIRA_ENV,
	...IDENTITY_ENV,
	...CMS_ENV,
	VATUSA_API_KEY: 'made-up-key'
} as unknown as Record<string, string>;
const NOW = new Date('2026-11-20T18:00:00Z');
/** Another active teacher qualified on the course: a cover. */
const COVER = { cid: '1000002', initials: 'CV' };

/** A record the first gradesheet filed, one VATUSA's form filed, and one at another facility. */
const RECORDS = {
	[STUDENT.cid]: [
		{ id: 81, session_date: '2026-11-10 15:00:00', position: 'XXX_GND' },
		{ id: 82, session_date: '2026-11-11 15:00:00', position: 'XXX_GND' },
		{ id: 83, session_date: '2026-11-12 15:00:00', position: 'YYY_GND', facility_id: 'ZXX' }
	]
};

let db: Database;
let users: Record<string, Reply>;
let cms: ReturnType<typeof fakeCms>;

beforeEach(async () => {
	vi.useFakeTimers({ toFake: ['Date'], now: NOW });
	vi.spyOn(console, 'info').mockImplementation(() => {});
	vi.spyOn(console, 'error').mockImplementation(() => {});
	vi.spyOn(console, 'warn').mockImplementation(() => {});
	db = testDb();
	const seeded = await seedStudent(db, {
		request: {
			createdAt: new Date('2026-11-01T12:00:00Z'),
			statusSince: new Date('2026-11-02T12:00:00Z'),
			availability: 'Weeknights after 2300Z.',
			notificationPreference: 'discord',
			editionId: 'x-gc-v1',
			editionNumber: 1
		}
	});
	const cover = await seedStudent(db, {
		member: null,
		request: null,
		teacher: { cid: COVER.cid, initials: COVER.initials },
		teacherMember: { firstName: 'Kim', lastName: 'Cover' }
	});
	users = {
		...seeded.users,
		...cover.users,
		[STUDENT.cid]: { sub: STUDENT.cid, preferred_name: null, pronouns: 'they/them' }
	};
	cms = fakeCms();
	const trk = fakeBoard({ 'TRK-1': { status: 'In Training' } });
	vi.stubGlobal(
		'fetch',
		identityBeside(routeFetch(trk, fakeVatusaRecords(RECORDS), cms), { users }).fetch
	);
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.useRealTimers();
	vi.restoreAllMocks();
});

const setRequest = (values: Partial<InsertEnrollment>) =>
	db.update(enrollmentsTable).set(values).where(eq(enrollmentsTable.id, 'req-1'));

async function run(viewer = TEACHER.cid, roles: string[] = []) {
	return (await load({
		locals: { db, session: testSession({ cid: viewer }, roles) },
		params: { cid: STUDENT.cid, key: 'TRK-1' },
		platform: { env: ENV }
	} as unknown as Parameters<typeof load>[0])) as any;
}

/** The request's records page, where its training records are. */
async function records(viewer = TEACHER.cid, roles: string[] = []) {
	return (await loadRecords({
		locals: { db, session: testSession({ cid: viewer }, roles) },
		params: { cid: STUDENT.cid, key: 'TRK-1' },
		platform: { env: ENV }
	} as unknown as Parameters<typeof loadRecords>[0])) as any;
}

/** The request's report page, where its lesson plans are. */
async function report(viewer = TEACHER.cid, roles: string[] = []) {
	return (await loadReport({
		locals: { db, session: testSession({ cid: viewer }, roles) },
		params: { cid: STUDENT.cid, key: 'TRK-1' },
		platform: { env: ENV }
	} as unknown as Parameters<typeof loadReport>[0])) as any;
}

async function refusal(promise: Promise<unknown>) {
	try {
		await promise;
	} catch (thrown) {
		return thrown as { status: number; body?: { message: string } };
	}
	throw new Error('expected the load to refuse');
}

describe('who may open a request’s page, as a teacher', () => {
	it('opens to the assigned teacher, with no card, Jira link or staff actions', async () => {
		const data = await run();

		expect(data.viewer).toBe('teacher');
		expect(data.person).toEqual({ cid: STUDENT.cid, name: 'Jo Rivera', pronouns: 'they/them' });
		expect(data.request).toMatchObject({
			key: 'TRK-1',
			status: 'in-training',
			teacher: 'Sam Teacher',
			availability: 'Weeknights after 2300Z.',
			contact: 'Discord message',
			edition: 'X-GC edition 1'
		});
		expect(data.offer).toMatchObject({
			teach: true,
			resume: null,
			changeNext: true,
			report: true,
			claim: false,
			result: false
		});
		expect(data.card).toBeNull();
		expect(data.jiraUrl).toBeNull();
		expect(data.row).toBeNull();
		expect(data.stages).toEqual([]);
		expect(data.place).toBeNull();
	});

	it('gives the request’s teacher its timeline, a failed exam on its day', async () => {
		await setRequest({ reFailedOn: '2026-11-02' });
		const { timeline } = await run();

		expect(timeline.find((step: { key: string }) => step.key === 'exam-failed')).toMatchObject({
			label: 'Rating exam not passed',
			state: 'unmet',
			date: '2026-11-02'
		});
		// A record no gradesheet filed links to the request's records page: `/records/{id}` is the
		// student's own.
		const record = timeline.find((step: { key: string }) => step.key === 'record:82');
		expect(record.link).toEqual({
			href: `/students/${STUDENT.cid}/enrollments/TRK-1/records`,
			text: 'Training records'
		});
	});

	it('shows a teacher no one’s open lessons: those are a training admin’s to see', async () => {
		await startDraft(
			db,
			{
				enrollmentId: 'req-1',
				teacherCid: COVER.cid,
				setup: { planId: 'plan-x-gc-1', location: 'classroom', scenarioId: null, difficulty: null },
				editionUpdatedAt: '2026-11-01T00:00:00.000Z',
				planAsStarted: null
			},
			NOW
		);
		expect((await run()).openLessons).toEqual([]);
	});

	it('shows the teacher that the student was placed, and where, but not why', async () => {
		await setRequest({
			placedPlanId: 'plan-x-gc-2',
			placedReason: 'Made-up reason for staff.',
			placedBy: '3000001',
			placedAt: new Date('2026-11-05T12:00:00Z'),
			creditedPlanIds: ['plan-x-gc-1']
		});
		const data = await run();
		expect(data.placed).toEqual({
			code: 'X-GC-2',
			at: new Date('2026-11-05T12:00:00Z'),
			reason: null
		});
		expect(data.place).toBeNull();
	});

	it('opens to a teacher covering, with a cover’s actions', async () => {
		const data = await run(COVER.cid);

		expect(data.viewer).toBe('teacher');
		expect(data.offer).toMatchObject({ teach: true, changeNext: false, report: true });
	});

	it.each<[string, Partial<InsertEnrollment>]>([
		['Needs CATP', { status: 'needs-catp' }],
		['Rating Exam', { status: 'rating-exam' }]
	])('opens at %s', async (_, values) => {
		await setRequest(values);
		expect((await run(COVER.cid)).viewer).toBe('teacher');
	});

	it('says why an evaluator who gave more than 40% can’t claim, by the saved shares', async () => {
		await setRequest({ status: 'rating-exam' });
		await db
			.update(teacherQualificationsTable)
			.set({ level: 'evaluator' })
			.where(eq(teacherQualificationsTable.cid, COVER.cid));
		const byTeacher = new Map([
			[COVER.cid, 5_000],
			[TEACHER.cid, 5_000]
		]);
		await saveShares(db, { id: 'req-1' }, { known: true, totalSeconds: 10_000, byTeacher }, NOW);

		expect((await run(COVER.cid)).offer).toMatchObject({
			claim: false,
			claimRefused: "You gave 50% of their training, so you can't examine."
		});

		byTeacher.set(COVER.cid, 4_000);
		byTeacher.set(TEACHER.cid, 6_000);
		await saveShares(db, { id: 'req-1' }, { known: true, totalSeconds: 10_000, byTeacher }, NOW);
		expect((await run(COVER.cid)).offer).toMatchObject({ claim: true, claimRefused: null });
	});

	it('offers Release this exam to the examiner on the card, and not to another teacher', async () => {
		await setRequest({ status: 'rating-exam', reInstructor: COVER.initials });

		const examiner = await run(COVER.cid);
		expect(examiner.offer).toMatchObject({ release: true });
		expect(examiner.release).toBe(false);
		expect((await run()).offer).toMatchObject({ release: false });
	});

	it('says why the assigned teacher who gave more than 40% can’t claim, as for anyone', async () => {
		await setRequest({ status: 'rating-exam' });
		await db
			.update(teacherQualificationsTable)
			.set({ level: 'evaluator' })
			.where(eq(teacherQualificationsTable.cid, TEACHER.cid));
		const byTeacher = new Map([
			[TEACHER.cid, 6_000],
			[COVER.cid, 4_000]
		]);
		await saveShares(db, { id: 'req-1' }, { known: true, totalSeconds: 10_000, byTeacher }, NOW);

		expect((await run()).offer).toMatchObject({
			claim: false,
			claimRefused: "You gave 60% of their training, so you can't examine."
		});
	});

	it.each<[string, Partial<InsertEnrollment>]>([
		['the waitlist', { status: 'waitlist' }],
		['Audit', { status: 'certification-update' }],
		['a closed request', { status: 'completed' }],
		['a withdrawn request', { withdrawnAt: new Date('2026-11-15T12:00:00Z') }]
	])('is a 404 to a teacher at %s', async (_, values) => {
		await setRequest(values);

		const thrown = await refusal(run());
		expect(thrown.status).toBe(404);
		expect(thrown.body?.message).toBe('No enrollment in the app for TRK-1.');
	});

	it('is a 404 to a teacher not qualified on the course', async () => {
		await setRequest({ course: 'A-GC' });

		const thrown = await refusal(run(COVER.cid));
		expect(thrown.status).toBe(404);
	});

	it('is a 404 to a teacher on LOA, and to a former teacher', async () => {
		await db.update(teachersTable).set({ status: 'loa' }).where(eq(teachersTable.cid, COVER.cid));
		expect((await refusal(run(COVER.cid))).status).toBe(404);

		await db
			.update(teachersTable)
			.set({ status: 'active', removedAt: new Date('2026-11-01T00:00:00Z') })
			.where(eq(teachersTable.cid, COVER.cid));
		expect((await refusal(run(COVER.cid))).status).toBe(404);
	});

	it('is a 404 to a teacher on their own request', async () => {
		await setRequest({ cid: COVER.cid });

		const thrown = await refusal(
			Promise.resolve(
				load({
					locals: { db, session: testSession({ cid: COVER.cid }) },
					params: { cid: COVER.cid, key: 'TRK-1' },
					platform: { env: ENV }
				} as unknown as Parameters<typeof load>[0])
			)
		);
		expect(thrown.status).toBe(404);
	});

	it('gives staff who manage students and also teach the staff’s page', async () => {
		const data = await run(COVER.cid, ['training:students:manage']);

		expect(data.viewer).toBe('staff');
		expect(data.offer).toBeNull();
	});

	it('is a 404 to anyone else: other staff, and members', async () => {
		for (const roles of [['training:certifications:edit'], []]) {
			const thrown = await refusal(run('1000999', roles));
			expect(thrown.status).toBe(404);
			expect(thrown.body?.message).toBe('No enrollment in the app for TRK-1.');
		}
	});

	it('gives a training admin who also teaches the admin’s page', async () => {
		const data = await run(COVER.cid, ['training:admin']);

		expect(data.viewer).toBe('admin');
		expect(data.row).toMatchObject({ id: 'req-1' });
		expect(data.offer).toBeNull();
	});
});

describe('what a teacher sees of a gradesheet student', () => {
	it.each<[string, string, string[]]>([
		['the request’s teacher', TEACHER.cid, []],
		['a training admin', '3000009', ['training:admin']]
	])(
		'reads no lesson plans or report on the request page for %s, and links Passed to the report page',
		async (_, viewer, roles) => {
			await seedGradesheet(db, { vatusaRecordId: 81 });
			const data = await run(viewer, roles);

			expect(data).not.toHaveProperty('plans');
			expect(data).not.toHaveProperty('report');
			expect(data).not.toHaveProperty('reportUnreadable');
			expect(data.progress).toEqual({
				passed: 0,
				of: 2,
				href: `/students/${STUDENT.cid}/enrollments/TRK-1/report`
			});
		}
	);

	it('rolls the lessons up by lesson plan: passed, not passed, not started, and how many', async () => {
		let data = await report();
		expect(data.plans).toEqual({
			unreadable: false,
			rows: [
				{
					code: 'X-GC-1',
					title: 'Made-up lesson X-GC-1',
					lessons: 0,
					standing: 'not-started',
					gradesheet: null
				},
				{
					code: 'X-GC-2',
					title: 'Made-up lesson X-GC-2',
					lessons: 0,
					standing: 'not-started',
					gradesheet: null
				}
			]
		});

		await seedGradesheet(db, { vatusaRecordId: 81 });
		await seedGradesheet(db, {
			id: 'sheet-2',
			lessonPlanId: 'plan-x-gc-2',
			planCode: 'X-GC-2',
			planTitle: 'Made-up lesson X-GC-2',
			startedAt: new Date('2026-11-12T15:00:00Z'),
			filedAt: new Date('2026-11-12T16:00:00Z'),
			lines: [lineAt(1, 'plan-x-gc-2-t1')],
			minimum: { position: 2, number: 2, label: 'Shaky', description: '' },
			result: 'not-passed'
		});
		// Voided: counts towards nothing.
		await seedGradesheet(db, {
			id: 'sheet-3',
			lessonPlanId: 'plan-x-gc-2',
			startedAt: new Date('2026-11-13T15:00:00Z'),
			filedAt: new Date('2026-11-13T16:00:00Z'),
			voidedAt: new Date('2026-11-14T12:00:00Z')
		});
		await setRequest({ lessonPasses: { 'plan-x-gc-1': 'sheet-1' } });

		data = await report();
		expect(data.plans.rows).toEqual([
			{
				code: 'X-GC-1',
				title: 'Made-up lesson X-GC-1',
				lessons: 1,
				standing: 'passed',
				gradesheet: 'sheet-1'
			},
			{
				code: 'X-GC-2',
				title: 'Made-up lesson X-GC-2',
				lessons: 1,
				standing: 'not-passed',
				gradesheet: 'sheet-2'
			}
		]);
	});

	it('shows an incomplete lesson as Incomplete, on its lesson plan and on its training record', async () => {
		await seedGradesheet(db, {
			vatusaRecordId: 81,
			lines: [{ ...lineAt(3, 'plan-x-gc-1-t1'), mark: 'not-observed' }],
			result: 'incomplete'
		});
		const data = await records();

		const plan = (await report()).plans.rows[0];
		expect(plan).toMatchObject({ code: 'X-GC-1', lessons: 1, standing: 'incomplete' });
		expect(STANDING_BADGE[plan.standing as PlanStanding]).toEqual({
			label: 'Incomplete',
			variant: 'yellow'
		});
		expect(data.records.find((record: any) => record.id === 81).lesson.result).toEqual({
			label: 'Incomplete',
			variant: 'yellow'
		});
	});

	it('shows each result as its gradesheet stores it, judging nothing again from the lines', async () => {
		// By its lines alone the first passes, and the later one is a repeat already passed.
		await seedGradesheet(db, { result: 'incomplete' });
		await seedGradesheet(db, {
			id: 'sheet-2',
			startedAt: new Date('2026-11-12T15:00:00Z'),
			filedAt: new Date('2026-11-12T16:00:00Z'),
			lines: [lineAt(1, 'plan-x-gc-1-t1')],
			result: 'not-passed'
		});
		const data = await records();

		expect((await report()).plans.rows[0]).toMatchObject({
			code: 'X-GC-1',
			lessons: 2,
			standing: 'not-passed'
		});
		const results = Object.fromEntries(
			data.records
				.filter((record: any) => record.lesson)
				.map((record: any) => [record.lesson.id, record.lesson.result?.label ?? null])
		);
		expect(results).toEqual({ 'sheet-1': 'Incomplete', 'sheet-2': 'Not passed' });
	});

	it.each<[string, string, string[]]>([
		['the request’s teacher', TEACHER.cid, []],
		['a training admin', '3000009', ['training:admin']]
	])(
		'links each lesson plan to its latest gradesheet, a voided one aside, for %s',
		async (_, viewer, roles) => {
			await seedGradesheet(db, { result: 'not-passed', lines: [lineAt(1, 'plan-x-gc-1-t1')] });
			await seedGradesheet(db, {
				id: 'sheet-2',
				startedAt: new Date('2026-11-12T15:00:00Z'),
				filedAt: new Date('2026-11-12T16:00:00Z')
			});
			await seedGradesheet(db, {
				id: 'sheet-3',
				startedAt: new Date('2026-11-13T15:00:00Z'),
				filedAt: new Date('2026-11-13T16:00:00Z'),
				voidedAt: new Date('2026-11-14T12:00:00Z')
			});

			const data = await report(viewer, roles);
			expect(
				data.plans.rows.map((row: { code: string; gradesheet: string | null }) => [
					row.code,
					row.gradesheet
				])
			).toEqual([
				['X-GC-1', 'sheet-2'],
				['X-GC-2', null]
			]);
		}
	);

	it('lists what is outstanding on a next lesson that is a repeat, and nothing on a first', async () => {
		expect((await run()).outstanding).toBeNull();

		await seedGradesheet(db, {
			lessonPlanId: 'plan-x-gc-2',
			planCode: 'X-GC-2',
			lines: [lineAt(1, 'plan-x-gc-2-t1')],
			result: 'not-passed'
		});
		await setRequest({ nextLessonPlanId: 'plan-x-gc-2' });

		expect((await run()).outstanding).toEqual({
			code: 'X-GC-2',
			items: [{ number: '1.1', name: 'Issue a made-up clearance', reason: null }]
		});
	});

	describe('Outstanding’s reasons', () => {
		const task = 'plan-x-gc-2-t1';
		const below = (reason: 'knowledge' | 'skill' | null) => ({
			...lineAt(1, task),
			reason
		});
		const sheet = (id: string, day: number, overrides: Record<string, unknown> = {}) =>
			seedGradesheet(db, {
				id,
				lessonPlanId: 'plan-x-gc-2',
				planCode: 'X-GC-2',
				result: 'not-passed',
				startedAt: new Date(`2026-11-${day}T15:00:00Z`),
				filedAt: new Date(`2026-11-${day}T16:00:00Z`),
				...overrides
			});
		const reasons = async () =>
			(await run()).outstanding.items.map((i: { reason: string | null }) => i.reason);

		beforeEach(() => setRequest({ nextLessonPlanId: 'plan-x-gc-2' }));

		it('takes the reason from the newest lesson that graded the task', async () => {
			await sheet('old', 10, { lines: [below('knowledge')] });
			await sheet('new', 12, { lines: [below('skill')] });
			expect(await reasons()).toEqual(['skill']);
		});

		it('skips a newer voided gradesheet', async () => {
			await sheet('old', 10, { lines: [below('knowledge')] });
			await sheet('new', 12, {
				lines: [below('skill')],
				voidedAt: new Date('2026-11-13T12:00:00Z')
			});
			expect(await reasons()).toEqual(['knowledge']);
		});

		it('shows none when the latest grade has no reason, or the task was never graded', async () => {
			await sheet('old', 10, { lines: [below('knowledge')] });
			await sheet('new', 12, { lines: [below(null)] });
			expect(await reasons()).toEqual([null]);

			await db.delete(gradesheetsTable);
			await sheet('blank', 10, { lines: [{ ...lineAt(1, task), mark: 'not-observed' }] });
			expect(await reasons()).toEqual([null]);
		});

		it('passes over a newer line with no grade to the older one that has it', async () => {
			await sheet('old', 10, { lines: [below('knowledge')] });
			await sheet('new', 12, { lines: [{ ...lineAt(1, task), mark: 'not-observed' }] });
			expect(await reasons()).toEqual(['knowledge']);
		});

		it('never takes a reason from a hidden met-earlier line, and none exists without one', async () => {
			const hidden = {
				taskId: task,
				number: '1.1',
				name: 'Issue a made-up clearance',
				required: true,
				mark: null,
				metBy: 'sheet-elsewhere',
				reason: 'skill'
			};
			await sheet('hidden', 12, { lines: [hidden] });
			expect(await reasons()).toEqual([null]);

			await sheet('old', 10, { lines: [below('knowledge')] });
			expect(await reasons()).toEqual(['knowledge']);
		});
	});

	it('flags identity down, and says nothing while identity answers', async () => {
		expect((await run()).identityDown).toBe(false);

		users[STUDENT.cid] = 'down';
		const data = await run();
		expect(data.identityDown).toBe(true);
		expect(data.person.pronouns).toBeNull();
	});

	it('shows a gradesheet’s record as its lesson, and no other facility’s records', async () => {
		await seedGradesheet(db, { vatusaRecordId: 81 });
		const data = await records();

		expect(data.records.map((record: any) => record.id)).toEqual([82, 81]);
		expect(data.records.find((record: any) => record.id === 81).lesson).toEqual({
			id: 'sheet-1',
			plan: 'X-GC-1',
			title: 'Made-up lesson X-GC-1',
			result: { label: 'Passed', variant: 'green' },
			voided: false,
			filed: true,
			linked: true
		});
		expect(data.records.find((record: any) => record.id === 82).lesson).toBeNull();
	});

	it('badges a lesson stored Already passed in grey', async () => {
		await seedGradesheet(db, { vatusaRecordId: 81, result: 'neutral' });
		const data = await records();

		expect(data.records.find((record: any) => record.id === 81).lesson.result).toEqual({
			label: 'Already passed',
			variant: 'gray'
		});
	});

	it('lists every gradesheet of the request: one VATUSA doesn’t hold yet, and a voided one', async () => {
		await seedGradesheet(db, { vatusaRecordId: 81 });
		await seedGradesheet(db, {
			id: 'sheet-2',
			startedAt: new Date('2026-11-14T15:00:00Z'),
			filedAt: new Date('2026-11-14T16:00:00Z')
		});
		await seedGradesheet(db, {
			id: 'sheet-3',
			startedAt: new Date('2026-11-13T15:00:00Z'),
			filedAt: new Date('2026-11-13T16:00:00Z'),
			voidedAt: new Date('2026-11-13T18:00:00Z')
		});

		const data = await records();
		expect(
			data.records.map((record: any) => [
				record.key,
				record.lesson && {
					voided: record.lesson.voided,
					filed: record.lesson.filed,
					result: record.lesson.result?.label ?? null
				}
			])
		).toEqual([
			['gradesheet:sheet-2', { voided: false, filed: false, result: 'Passed' }],
			['gradesheet:sheet-3', { voided: true, filed: false, result: null }],
			['record:82', null],
			['gradesheet:sheet-1', { voided: false, filed: true, result: 'Passed' }]
		]);
	});

	it('says the lesson plans can’t be read while the CMS is down, and loads the rest', async () => {
		cms.fail('down');
		const data = await run();

		expect((await report()).plans).toEqual({ unreadable: true, rows: [] });
		expect(data.request.edition).toBeNull();
		expect(data.request.key).toBe('TRK-1');
	});

	it('has no lesson plans for a student without gradesheets', async () => {
		await setRequest({ editionId: null, editionNumber: null });
		const data = await run();

		expect((await report()).plans).toBeNull();
		expect(data.progress).toBeNull();
		expect(data.outstanding).toBeNull();
		expect(data.request.edition).toBeNull();
	});
});

/** One graded line of a gradesheet, at the scale's point `position`. */
function lineAt(position: number, taskId: string) {
	return {
		taskId,
		number: '1.1',
		name: 'Issue a made-up clearance',
		required: true,
		mark: { position, number: position, label: `Point ${position}` },
		reason: null,
		comment: ''
	};
}

/** A POST to one of this page's actions by the person with this CID. */
function post(name: string, cid: string, fields: Record<string, string>) {
	const body = new FormData();
	for (const [field, value] of Object.entries(fields)) body.set(field, value);
	return {
		locals: { db, session: testSession({ cid, name: 'Sam Teacher' }) },
		params: { cid: STUDENT.cid, key: 'TRK-1' },
		request: new Request(
			`https://training.test/students/${STUDENT.cid}/enrollments/TRK-1?/${name}`,
			{
				method: 'POST',
				body
			}
		),
		platform: { env: ENV }
	} as any;
}

describe('a teacher’s actions from the request’s page, as from /teach', () => {
	it('lets the assigned teacher change the next lesson', async () => {
		const result = await actions.changeNext(
			post('changeNext', TEACHER.cid, { id: 'req-1', plan: 'plan-x-gc-2' })
		);
		expect(result).toEqual({
			flowDone:
				'Jo Rivera’s next lesson is X-GC-2 Made-up lesson X-GC-2. They see it on their page.'
		});
	});

	it('refuses a teacher covering, as /teach does', async () => {
		const result = await actions.changeNext(
			post('changeNext', COVER.cid, { id: 'req-1', plan: 'plan-x-gc-2' })
		);
		expect(result).toMatchObject({ status: 403, data: { flowError: NOT_YOURS } });
	});
});
