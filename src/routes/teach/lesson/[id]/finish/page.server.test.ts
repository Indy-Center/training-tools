import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import type { Database } from '$lib/server/db';
import { testDb } from '$lib/server/test-db';
import { enrollmentsTable } from '$lib/db/schema/enrollments';
import { gradesheetsTable } from '$lib/db/schema/gradesheets';
import { lessonDraftsTable } from '$lib/db/schema/lessons';
import { teachersTable } from '$lib/db/schema/teachers';
import type { Grades } from '$lib/grading';
import { planAsStarted } from '$lib/lesson-draft';
import type { ToFix } from '$lib/lesson-finish';
import { saveDraft, startDraft } from '$lib/server/lessons/drafts';
import { CMS_ENV, fakeCms, fakeEdition, fakeLessonPlan } from '$lib/testing/cms';
import { routeFetch } from '$lib/testing/fetch';
import { testSession } from '$lib/testing/identity';
import { describeNamedActions } from '$lib/testing/named-actions';
import { seedStudent, STUDENT, TEACHER } from '$lib/testing/seed';
import { actions, load } from './+page.server';

/**
 * Finishing a lesson: Finish's load and File, on the in-memory D1 with the
 * CMS faked at `fetch`. Every person, plan and position is made up.
 */

describeNamedActions('/teach/lesson/[id]/finish', actions, ['file']);

const ENV = CMS_ENV as unknown as Partial<Env>;
const OTHER = '1000002';
const STALE = 'This lesson was changed in another tab. Reload to carry on.';
const STARTED = new Date('2026-11-20T15:00:00Z');
const NOW = new Date('2026-11-20T16:10:00Z');

const statements = { knowledge: 'Knows it.', skill: 'Does it.' };
const task = (plan: string, n: number, name: string, required: boolean) => ({
	id: `${plan}-t${n}`,
	task: { id: `task-1-${n}`, number: `1.${n}`, name },
	required,
	statements,
	teacherNotes: ''
});
/** Two required tasks and an optional one, each graded. */
const tasksOf = (plan: string) => [
	task(plan, 1, 'Taxi a made-up aircraft', true),
	task(plan, 2, 'Hold a made-up aircraft', true),
	task(plan, 3, 'Read a made-up strip', false)
];
/** X-GC: three lesson plans and an exam, on the four-point scale with a minimum of its third point. */
const edition = () =>
	fakeEdition({
		modules: [
			{
				id: 'module-1',
				title: 'Made-up basics',
				description: '',
				lessonPlans: [
					fakeLessonPlan('X-GC-1', { tasks: tasksOf('p1') }),
					fakeLessonPlan('X-GC-2', { tasks: tasksOf('p2') }),
					fakeLessonPlan('X-GC-EX', { isExam: true }),
					fakeLessonPlan('X-GC-3', { tasks: tasksOf('p3') })
				]
			}
		]
	});

const point = (position: number) => ({
	position,
	number: position,
	label: ['Not yet', 'Nearly', 'Steady', 'Sharp'][position - 1]
});
const grades = (marks: Grades['marks'], rest: Partial<Grades> = {}): Grades => ({
	marks,
	reasons: {},
	comments: {},
	...rest
});

let db: Database;
let cms: ReturnType<typeof fakeCms>;

/** Start a lesson on a plan, give it grades, and answer its draft's id. */
async function teach(
	code: 'X-GC-1' | 'X-GC-2' | 'X-GC-3',
	given: Grades,
	opts: { teacherCid?: string; startedAt?: Date } = {}
) {
	const ed = edition();
	const planId = `plan-${code.toLowerCase()}`;
	const { draft } = await startDraft(
		db,
		{
			enrollmentId: 'req-1',
			teacherCid: opts.teacherCid ?? TEACHER.cid,
			setup: {
				planId,
				location: 'sweatbox',
				scenarioId: `${planId}-s1`,
				difficulty: 'easy'
			},
			editionUpdatedAt: ed.version.updatedAt,
			planAsStarted: planAsStarted(ed, planId)
		},
		opts.startedAt ?? STARTED
	);
	await saveDraft(
		db,
		{
			id: draft.id,
			teacherCid: draft.teacherCid,
			revision: 0,
			content: { outline: {}, grades: given }
		},
		STARTED
	);
	return draft.id;
}

beforeEach(async () => {
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(NOW);
	db = testDb();
	vi.spyOn(console, 'error').mockImplementation(() => {});
	vi.spyOn(console, 'warn').mockImplementation(() => {});
	cms = fakeCms({ editions: [edition()] });
	vi.stubGlobal('fetch', routeFetch(cms));
	await seedStudent(db, {
		request: { status: 'in-training', editionId: 'x-gc-v1', editionNumber: 1 }
	});
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

function event(cid: string, id: string, form?: Record<string, string>) {
	const url = new URL(`https://training.example.com/teach/lesson/${id}/finish`);
	const body = new FormData();
	for (const [key, value] of Object.entries(form ?? {})) body.set(key, value);
	return {
		locals: { db, session: testSession({ cid }) },
		url,
		params: { id },
		platform: { env: ENV },
		request: new Request(url, { method: 'POST', body })
	};
}

type Loaded = {
	draft: { id: string; revision: number; startedAt: Date };
	student: { cid: string; name: string };
	plan: { id: string; code: string; title: string; time: number | null; tasks: { id: string }[] };
	minimumPosition: number | null;
	grades: Grades;
	filed: { id: string }[];
	plans: { id: string; code: string; title: string; isExam: boolean }[];
	settled: string[];
	positions: string[];
	duration: string;
};

const loadAs = async (cid: string, id: string) =>
	(await load(event(cid, id) as unknown as Parameters<typeof load>[0])) as Loaded;

const FIELDS = {
	revision: '1',
	next: 'plan-x-gc-2',
	start: STARTED.toISOString(),
	duration: '1:05',
	position: 'XXX_GND',
	generalComments: 'A steady lesson.'
};

const fileAs = (cid: string, id: string, fields: Partial<typeof FIELDS> = {}) =>
	actions.file(
		event(cid, id, { ...FIELDS, ...fields }) as unknown as Parameters<typeof actions.file>[0]
	);

/** What File answered: a redirect's place, or a failure's status and data. */
async function filing(cid: string, id: string, fields: Partial<typeof FIELDS> = {}) {
	try {
		const result = (await fileAs(cid, id, fields)) as {
			status: number;
			data: { error?: string; toFix?: ToFix[]; problems?: Record<string, string> };
		};
		return { status: result.status, ...result.data };
	} catch (thrown) {
		return thrown as { status: number; location?: string };
	}
}

const sheets = () => db.select().from(gradesheetsTable);
const drafts = () => db.select().from(lessonDraftsTable);
const request = async () =>
	(await db.select().from(enrollmentsTable).where(eq(enrollmentsTable.id, 'req-1')))[0];

/** X-GC-1 with every task at or above the minimum. */
const PASSING = grades({ 'p1-t1': point(3), 'p1-t2': point(4), 'p1-t3': point(3) });

describe('/teach/lesson/[id]/finish load', () => {
	it('opens for its teacher with the plan, the grades, the plans for Next and the positions', async () => {
		const id = await teach('X-GC-1', PASSING);
		const data = await loadAs(TEACHER.cid, id);

		expect(data.draft).toEqual({ id, revision: 1, startedAt: STARTED });
		expect(data.student).toMatchObject({ cid: STUDENT.cid, name: 'Jo Rivera' });
		expect(data.plan).toMatchObject({ id: 'plan-x-gc-1', code: 'X-GC-1', time: 60 });
		expect(data.plan.tasks.map((t) => t.id)).toEqual(['p1-t1', 'p1-t2', 'p1-t3']);
		expect(data.minimumPosition).toBe(3);
		expect(data.grades).toEqual(PASSING);
		expect(data.filed).toEqual([]);
		expect(data.plans.map((p) => [p.code, p.isExam])).toEqual([
			['X-GC-1', false],
			['X-GC-2', false],
			['X-GC-EX', true],
			['X-GC-3', false]
		]);
		expect(data.settled).toEqual([]);
		expect(data.positions).toEqual([
			'XXX_GND',
			'XXX_TWR',
			'ZID_DEL',
			'ZID_GND',
			'ZID_TWR',
			'ZID_APP',
			'ZID_DEP',
			'ZID_CTR',
			'ZID_FSS'
		]);
		// From Start to now.
		expect(data.duration).toBe('1:10');
	});

	it('gives another teacher a 404', async () => {
		const id = await teach('X-GC-1', PASSING);
		await db.insert(teachersTable).values({ cid: OTHER, roles: ['MTR'] });
		await expect(loadAs(OTHER, id)).rejects.toMatchObject({ status: 404 });
	});

	it('answers 503 with the line while the catalogue or the edition can’t be read', async () => {
		const id = await teach('X-GC-1', PASSING);
		cms.fail('down', (call) => call.read === 'catalogue');
		await expect(loadAs(TEACHER.cid, id)).rejects.toMatchObject({
			status: 503,
			body: { message: "This lesson can't be opened right now: the course can't be read." }
		});
	});
});

describe('/teach/lesson/[id]/finish file', () => {
	it('saves the gradesheet with everything it shows, deletes the draft, and goes to /teach', async () => {
		const id = await teach(
			'X-GC-1',
			grades(
				{ 'p1-t1': point(3), 'p1-t2': point(2) },
				{ reasons: { 'p1-t2': 'skill' }, comments: { 'p1-t2': 'Crossed the hold line.' } }
			)
		);

		expect(await filing(TEACHER.cid, id, { next: 'plan-x-gc-1' })).toMatchObject({
			status: 303,
			location: `/teach?filed=${id}`
		});

		expect(await drafts()).toEqual([]);
		expect(await sheets()).toEqual([
			{
				id,
				enrollmentId: 'req-1',
				cid: STUDENT.cid,
				course: 'S-GC',
				teacherCid: TEACHER.cid,
				lessonPlanId: 'plan-x-gc-1',
				planCode: 'X-GC-1',
				planTitle: 'Made-up lesson X-GC-1',
				editionId: 'x-gc-v1',
				editionNumber: 1,
				outline: [{ title: 'Brief', items: [{ title: 'Runways', items: [] }] }],
				lines: [
					{
						taskId: 'p1-t1',
						number: '1.1',
						name: 'Taxi a made-up aircraft',
						required: true,
						mark: point(3),
						reason: null,
						comment: ''
					},
					{
						taskId: 'p1-t2',
						number: '1.2',
						name: 'Hold a made-up aircraft',
						required: true,
						mark: point(2),
						reason: 'skill',
						comment: 'Crossed the hold line.'
					},
					// Blank and optional: saved as not observed.
					{
						taskId: 'p1-t3',
						number: '1.3',
						name: 'Read a made-up strip',
						required: false,
						mark: 'not-observed',
						reason: null,
						comment: ''
					}
				],
				minimum: {
					position: 3,
					number: 3,
					label: 'Steady',
					description: 'Made-up description of point 3.'
				},
				scaleName: 'Made-up Scale',
				scale: [1, 2, 3, 4].map((position) => ({
					...point(position),
					description: `Made-up description of point ${position}.`
				})),
				location: 'sweatbox',
				scenarioName: 'A quiet morning',
				difficulty: 'easy',
				position: 'XXX_GND',
				startedAt: STARTED,
				durationMinutes: 65,
				generalComments: 'A steady lesson.',
				result: 'not-passed',
				nextLessonPlanId: 'plan-x-gc-1',
				nextPlanCode: 'X-GC-1',
				nextPlanTitle: 'Made-up lesson X-GC-1',
				filedAt: NOW
			}
		]);
		expect(await request()).toMatchObject({ lessonPasses: {}, nextLessonPlanId: 'plan-x-gc-1' });
	});

	it('records a pass on the request and keeps the next chosen', async () => {
		const id = await teach('X-GC-1', PASSING);
		await filing(TEACHER.cid, id, { next: 'plan-x-gc-3' });

		expect((await sheets())[0]).toMatchObject({ result: 'passed', nextPlanCode: 'X-GC-3' });
		expect(await request()).toMatchObject({
			lessonPasses: { 'plan-x-gc-1': id },
			nextLessonPlanId: 'plan-x-gc-3'
		});
	});

	it('makes one gradesheet when the same draft is filed twice', async () => {
		const id = await teach('X-GC-1', PASSING);
		const first = await filing(TEACHER.cid, id);
		const second = await filing(TEACHER.cid, id);

		expect(first).toMatchObject({ status: 303, location: `/teach?filed=${id}` });
		expect(second).toMatchObject({ status: 303, location: `/teach?filed=${id}` });
		expect(await sheets()).toHaveLength(1);
	});

	it('gives another teacher a 404, before and after it is filed, and files nothing', async () => {
		const id = await teach('X-GC-1', PASSING);
		await db.insert(teachersTable).values({ cid: OTHER, roles: ['MTR'] });

		expect(await filing(OTHER, id)).toMatchObject({ status: 404 });
		expect(await sheets()).toEqual([]);
		expect(await drafts()).toHaveLength(1);

		await filing(TEACHER.cid, id);
		expect(await filing(OTHER, id)).toMatchObject({ status: 404 });
		expect(await sheets()).toHaveLength(1);
	});

	it('refuses a stale revision, files nothing and keeps the draft', async () => {
		const id = await teach('X-GC-1', PASSING);
		// Another tab saves after Finish was opened.
		await saveDraft(
			db,
			{ id, teacherCid: TEACHER.cid, revision: 1, content: { outline: {}, grades: PASSING } },
			NOW
		);

		expect(await filing(TEACHER.cid, id)).toEqual({ status: 409, error: STALE });
		expect(await filing(TEACHER.cid, id, { revision: 'one' })).toEqual({
			status: 409,
			error: STALE
		});
		expect(await sheets()).toEqual([]);
		expect(await drafts()).toHaveLength(1);
		expect(await request()).toMatchObject({ lessonPasses: null, nextLessonPlanId: null });
	});

	describe('with something to fix', () => {
		async function refused(given: Grades, fields: Partial<typeof FIELDS> = {}) {
			const id = await teach('X-GC-1', given);
			const answer = await filing(TEACHER.cid, id, fields);
			expect(answer.status).toBe(400);
			expect(await sheets()).toEqual([]);
			expect(await drafts()).toHaveLength(1);
			return answer as unknown as { toFix: ToFix[]; problems: Record<string, string> };
		}

		it('stops for a required task with no mark', async () => {
			const { toFix } = await refused(grades({ 'p1-t1': point(3) }));
			expect(toFix).toEqual([
				{
					taskId: 'p1-t2',
					label: '1.2 Hold a made-up aircraft',
					message: 'needs a grade, or not observed'
				}
			]);
		});

		it('stops for a low grade with no reason or comment', async () => {
			const { toFix } = await refused(grades({ 'p1-t1': point(3), 'p1-t2': point(1) }));
			expect(toFix).toEqual([
				{
					taskId: 'p1-t2',
					label: '1.2 Hold a made-up aircraft',
					message: 'is below the minimum, so it needs a reason and a comment'
				}
			]);
		});

		it('stops for emoji in a comment and in the general comments', async () => {
			const { toFix } = await refused(
				grades(PASSING.marks, { comments: { 'p1-t1': 'Smooth 😀' } }),
				{ generalComments: 'Good work 🎉' }
			);
			expect(toFix.map((item) => [item.taskId ?? item.field, item.message])).toEqual([
				['p1-t1', "VATUSA can't keep emoji: take it out."],
				['generalComments', "VATUSA can't keep emoji: take it out."]
			]);
		});

		it('stops for an empty position', async () => {
			const { toFix } = await refused(PASSING, { position: '' });
			expect(toFix).toEqual([
				{
					field: 'position',
					label: 'Position',
					message: 'Pick the position the lesson was worked on.'
				}
			]);
		});

		it('refuses a start in the future', async () => {
			const { problems } = await refused(PASSING, { start: '2026-11-20T16:11:00.000Z' });
			expect(problems).toEqual({ start: "The start can't be in the future." });
		});

		it('refuses a duration it can’t read, and one of 0 or of 24 hours', async () => {
			expect((await refused(PASSING, { duration: '65 minutes' })).problems).toEqual({
				duration: 'Write it as hours and minutes, such as 1:30.'
			});
		});

		it('refuses a duration of 0, and of 24 hours', async () => {
			const id = await teach('X-GC-1', PASSING);
			for (const duration of ['0:00', '24:00']) {
				expect(await filing(TEACHER.cid, id, { duration })).toMatchObject({
					status: 400,
					problems: { duration: 'A lesson lasts more than 0 minutes and under 24 hours.' }
				});
			}
			expect(await sheets()).toEqual([]);
		});

		it('refuses an exam, or no plan, as next', async () => {
			const { problems } = await refused(PASSING, { next: 'plan-x-gc-ex' });
			expect(problems).toEqual({ next: 'Choose a lesson.' });
		});
	});

	it('files a lesson under half the plan’s time all the same', async () => {
		const id = await teach('X-GC-1', PASSING);
		expect(await filing(TEACHER.cid, id, { duration: '0:20' })).toMatchObject({ status: 303 });
		expect((await sheets())[0]).toMatchObject({ durationMinutes: 20 });
	});

	it('takes the Start typed in, and a lesson filed later can stand on it', async () => {
		const id = await teach('X-GC-1', PASSING);
		await filing(TEACHER.cid, id, { start: '2026-11-18T15:00:00.000Z' });
		expect((await sheets())[0].startedAt).toEqual(new Date('2026-11-18T15:00:00.000Z'));
	});

	describe('a repeat', () => {
		/** A first lesson on X-GC-1 that met its first task and not its second. */
		async function firstLesson() {
			const id = await teach(
				'X-GC-1',
				grades(
					{ 'p1-t1': point(3), 'p1-t2': point(1), 'p1-t3': point(4) },
					{ reasons: { 'p1-t2': 'skill' }, comments: { 'p1-t2': 'Crossed the hold line.' } }
				),
				{ startedAt: new Date('2026-11-10T15:00:00Z') }
			);
			await filing(TEACHER.cid, id, { start: '2026-11-10T15:00:00.000Z', next: 'plan-x-gc-1' });
			return id;
		}

		it('leaves out the blanks already met, and passes on the earlier grade', async () => {
			await firstLesson();
			const id = await teach('X-GC-1', grades({ 'p1-t2': point(3) }));

			const data = await loadAs(TEACHER.cid, id);
			expect(data.filed).toHaveLength(1);

			expect(await filing(TEACHER.cid, id)).toMatchObject({ status: 303 });
			const sheet = (await sheets()).find((row) => row.id === id)!;
			expect(sheet.lines.map((line) => line.taskId)).toEqual(['p1-t2']);
			expect(sheet.result).toBe('passed');
			expect(await request()).toMatchObject({ lessonPasses: { 'plan-x-gc-1': id } });
		});

		it('still stops for a blank required task that was not met', async () => {
			await firstLesson();
			const id = await teach('X-GC-1', grades({}));
			expect(await filing(TEACHER.cid, id)).toMatchObject({
				status: 400,
				toFix: [{ taskId: 'p1-t2', message: 'needs a grade, or not observed' }]
			});
		});

		it('keeps a pass after a worse repeat, which is neither passed nor not passed', async () => {
			const passed = await teach('X-GC-1', PASSING, {
				startedAt: new Date('2026-11-10T15:00:00Z')
			});
			await filing(TEACHER.cid, passed, { start: '2026-11-10T15:00:00.000Z' });

			const worse = await teach(
				'X-GC-1',
				grades(
					{ 'p1-t1': point(1) },
					{ reasons: { 'p1-t1': 'knowledge' }, comments: { 'p1-t1': 'Forgot the route.' } }
				)
			);
			expect(await filing(TEACHER.cid, worse, { next: 'plan-x-gc-1' })).toMatchObject({
				status: 303
			});

			expect((await sheets()).find((row) => row.id === worse)!.result).toBe('neutral');
			expect(await request()).toMatchObject({
				lessonPasses: { 'plan-x-gc-1': passed },
				nextLessonPlanId: 'plan-x-gc-1'
			});
		});
	});

	it('takes no next when a pass leaves nothing to teach, and keeps none', async () => {
		for (const [code, next] of [
			['X-GC-1', 'plan-x-gc-2'],
			['X-GC-2', 'plan-x-gc-3']
		] as const) {
			const n = code === 'X-GC-1' ? 'p1' : 'p2';
			const id = await teach(code, grades({ [`${n}-t1`]: point(3), [`${n}-t2`]: point(3) }));
			await filing(TEACHER.cid, id, { next });
		}
		const last = await teach('X-GC-3', grades({ 'p3-t1': point(3), 'p3-t2': point(3) }));

		expect(await filing(TEACHER.cid, last, { next: '' })).toMatchObject({ status: 303 });
		expect((await sheets()).find((row) => row.id === last)).toMatchObject({
			result: 'passed',
			nextLessonPlanId: null,
			nextPlanCode: null,
			nextPlanTitle: null
		});
		expect(await request()).toMatchObject({ nextLessonPlanId: null });
	});

	it('answers 503 and files nothing while the edition can’t be read', async () => {
		const id = await teach('X-GC-1', PASSING);
		cms.fail('down');
		// No copy was ever kept: nothing has read the CMS yet.
		expect(await filing(TEACHER.cid, id)).toEqual({
			status: 503,
			error: "This lesson can't be opened right now: the course can't be read."
		});
		expect(await sheets()).toEqual([]);
	});
});
