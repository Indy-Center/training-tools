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
import { CMS_ENV, fakeCatalogue, fakeCms, fakeEdition, fakeLessonPlan } from '$lib/testing/cms';
import { routeFetch } from '$lib/testing/fetch';
import { rosterMembersTable } from '$lib/db/schema/roster';
import {
	IDENTITY_ENV,
	identityBeside,
	testSession,
	usersWithInitials
} from '$lib/testing/identity';
import { fakeBoard, JIRA_ENV } from '$lib/testing/jira';
import { JIRA_FIELDS } from '$lib/server/jira/fields';
import { fakeLarry } from '$lib/testing/larry';
import { describeNamedActions } from '$lib/testing/named-actions';
import { NEWER_TEACHER, rosterMember, seedStudent, STUDENT, TEACHER } from '$lib/testing/seed';
import { fakeVatsim } from '$lib/testing/vatsim';
import { fakeVatusaRecords } from '$lib/testing/vatusa';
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
let vatusa: ReturnType<typeof fakeVatusaRecords>;
let env: Partial<Env>;

/** Start a lesson on a plan, give it grades, and answer its draft's id. */
async function teach(
	code: 'X-GC-1' | 'X-GC-2' | 'X-GC-3',
	given: Grades,
	opts: { teacherCid?: string; startedAt?: Date; location?: 'live' | 'classroom' } = {}
) {
	const ed = edition();
	const planId = `plan-${code.toLowerCase()}`;
	const sweatbox = opts.location === undefined;
	const { draft } = await startDraft(
		db,
		{
			enrollmentId: 'req-1',
			teacherCid: opts.teacherCid ?? TEACHER.cid,
			setup: {
				planId,
				location: opts.location ?? 'sweatbox',
				scenarioId: sweatbox ? `${planId}-s1` : null,
				difficulty: sweatbox ? 'easy' : null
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
	// No VATUSA key unless a test sets one: nothing is sent.
	env = ENV;
	vatusa = fakeVatusaRecords({}, { nextId: 70_001 });
	vi.stubGlobal('fetch', routeFetch(cms, vatusa));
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
		platform: { env },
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
	position: string | null;
	duration: string;
};

const loadAs = async (cid: string, id: string) =>
	(await load(event(cid, id) as unknown as Parameters<typeof load>[0])) as Loaded;

const FIELDS = {
	revision: '1',
	status: 'in-training',
	next: 'plan-x-gc-2',
	start: STARTED.toISOString(),
	duration: '1:05',
	position: 'XXX_GND',
	generalComments: 'A steady lesson.'
};

/** Finish's fields, and what the teacher confirmed of a start typed in earlier. */
type Sent = Partial<typeof FIELDS> & { confirmed?: string };

const fileAs = (cid: string, id: string, fields: Sent = {}) =>
	actions.file(
		event(cid, id, { ...FIELDS, ...fields }) as unknown as Parameters<typeof actions.file>[0]
	);

/** What File answered: a redirect's place, or a failure's status and data. */
async function filing(cid: string, id: string, fields: Sent = {}) {
	try {
		const result = (await fileAs(cid, id, fields)) as {
			status: number;
			data: {
				error?: string;
				toFix?: ToFix[];
				problems?: Record<string, string>;
				confirm?: string;
			};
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
		// The sweatbox scenario's student position.
		expect(data.position).toBe('XXX_GND');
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
				filedAt: NOW,
				// Tried at once; there is no VATUSA key here.
				vatusaRecordId: null,
				vatusaTestAt: null,
				vatusaFirstTriedAt: NOW,
				vatusaLastTriedAt: NOW,
				vatusaMessage: 'VATUSA_API_KEY is not set.',
				vatusaAlertedAt: null,
				// It ended nothing, so it owes the card no move.
				endsCourse: null,
				cardMovedAt: null,
				cardTestAt: null,
				cardStoppedAt: null,
				cardRefusedAt: null,
				cardMessage: null,
				cardAlertedAt: null,
				// Never corrected.
				revision: 0,
				correctedByCid: null,
				correctedAt: null,
				vatusaUpdateSince: null,
				vatusaUpdateAlertedAt: null,
				vatusaMissingAt: null,
				vatusaStill: null,
				// Never voided.
				voidedAt: null,
				voidedByCid: null,
				voidWrongStudent: null,
				voidReason: null,
				vatusaGoneAt: null,
				vatusaDeleteAlertedAt: null
			}
		]);
		expect(await request()).toMatchObject({ lessonPasses: {}, nextLessonPlanId: 'plan-x-gc-1' });
	});

	describe('sends the gradesheet to VATUSA straight after saving it', () => {
		const KEY = { VATUSA_API_KEY: 'made-up-key' };

		it('keeps VATUSA’s id for the record it filed', async () => {
			env = { ...ENV, ...KEY, CTRS_SUBMIT: 'live' } as Partial<Env>;
			const id = await teach('X-GC-1', PASSING);

			expect(await filing(TEACHER.cid, id)).toMatchObject({ status: 303 });

			const [call] = vatusa.sent('file');
			expect(vatusa.calls).toHaveLength(1);
			expect(call.cid).toBe(STUDENT.cid);
			expect(call.form).toMatchObject({
				instructor_id: TEACHER.cid,
				session_date: '2026-11-20 15:00',
				position: 'XXX_GND',
				duration: '01:05',
				location: '2',
				ots_status: '0'
			});
			expect(call.form.notes).toContain(`https://training.flyindycenter.com/gradesheets/${id}`);
			expect((await sheets())[0]).toMatchObject({ vatusaRecordId: 70_001, vatusaMessage: null });
		});

		it('sends it once when the same draft is filed twice', async () => {
			env = { ...ENV, ...KEY, CTRS_SUBMIT: 'live' } as Partial<Env>;
			const id = await teach('X-GC-1', PASSING);
			await filing(TEACHER.cid, id);
			await filing(TEACHER.cid, id);
			expect(vatusa.sent('file')).toHaveLength(1);
		});

		it.each([
			['refuses it', { refuse: 'Made-up refusal' }, 'Made-up refusal'],
			['can’t be reached', 'down', 'VATUSA did not answer.']
		] as const)('saves it and sends the teacher on when VATUSA %s', async (_, answer, message) => {
			env = { ...ENV, ...KEY, CTRS_SUBMIT: 'live' } as Partial<Env>;
			vatusa.answer('file', answer);
			const id = await teach('X-GC-1', PASSING);

			expect(await filing(TEACHER.cid, id)).toMatchObject({
				status: 303,
				location: `/teach?filed=${id}`
			});
			expect(await drafts()).toEqual([]);
			expect((await sheets())[0]).toMatchObject({ vatusaRecordId: null, vatusaMessage: message });
		});

		it('in test mode has VATUSA check it and marks it as a test', async () => {
			env = { ...ENV, ...KEY, CTRS_SUBMIT: 'test' } as unknown as Partial<Env>;
			const id = await teach('X-GC-1', PASSING);

			expect(await filing(TEACHER.cid, id)).toMatchObject({ status: 303 });

			expect(vatusa.sent('file').map((call) => call.test)).toEqual([true]);
			expect(vatusa.records(STUDENT.cid)).toEqual([]);
			expect((await sheets())[0]).toMatchObject({ vatusaRecordId: null, vatusaTestAt: NOW });
		});
	});

	describe('tells people on Discord once the gradesheet is saved', () => {
		let larry: ReturnType<typeof fakeLarry>;
		const link = (id: string) => `https://training.flyindycenter.com/gradesheets/${id}`;
		/** Each private message as who it went to and its embed. */
		const messages = () => larry.direct.map((message) => [message.cid, message.embeds?.[0]]);

		beforeEach(async () => {
			larry = fakeLarry();
			env = { ...ENV, ...IDENTITY_ENV, LARRY: larry.binding } as unknown as Partial<Env>;
			await db.update(enrollmentsTable).set({ notificationPreference: 'discord' });
		});

		/** Live filing with a key and identity, and no larry unless one is added. */
		const KEYED = {
			...ENV,
			...IDENTITY_ENV,
			VATUSA_API_KEY: 'made-up-key',
			CTRS_SUBMIT: 'live'
		} as unknown as Partial<Env>;

		/** A second teacher, who covers; identity knows both teachers' initials. */
		async function coverTeacher() {
			await db.insert(teachersTable).values({ cid: OTHER, roles: ['MTR'] });
			await db
				.insert(rosterMembersTable)
				.values(rosterMember({ cid: OTHER, firstName: 'Alex', lastName: 'Cover' }));
			const users = usersWithInitials({ [TEACHER.cid]: TEACHER.initials, [OTHER]: 'AC' });
			vi.stubGlobal('fetch', identityBeside(routeFetch(cms, vatusa), { users }).fetch);
		}

		it('messages the student the lesson plan, teacher, next and link, without the result', async () => {
			const id = await teach('X-GC-1', PASSING);

			expect(await filing(TEACHER.cid, id)).toMatchObject({ status: 303 });

			expect(messages()).toEqual([
				[
					STUDENT.cid,
					expect.objectContaining({
						title: 'Your gradesheet for X-GC-1 is ready',
						description: 'Sam Teacher filed your gradesheet for X-GC-1 Made-up lesson X-GC-1.',
						url: link(id),
						fields: [
							{ name: 'Lesson plan', value: 'X-GC-1 Made-up lesson X-GC-1', inline: false },
							{ name: 'Teacher', value: 'Sam Teacher', inline: false },
							{ name: 'Next', value: 'X-GC-2 Made-up lesson X-GC-2', inline: false }
						]
					})
				]
			]);
			expect(JSON.stringify(larry.direct)).not.toMatch(/passed/i);
			expect(larry.channel).toEqual([]);
		});

		it('messages nobody twice when the same draft is filed twice', async () => {
			const id = await teach('X-GC-1', PASSING);
			await filing(TEACHER.cid, id);
			await filing(TEACHER.cid, id);
			expect(larry.direct).toHaveLength(1);
		});

		it('doesn’t message a student who chose email', async () => {
			await db.update(enrollmentsTable).set({ notificationPreference: 'email' });
			const id = await teach('X-GC-1', PASSING);

			expect(await filing(TEACHER.cid, id)).toMatchObject({ status: 303 });

			expect(larry.calls).toEqual([]);
			expect(await sheets()).toHaveLength(1);
		});

		it('doesn’t message a student who made no contact choice', async () => {
			await db.update(enrollmentsTable).set({ notificationPreference: null });
			const id = await teach('X-GC-1', PASSING);

			expect(await filing(TEACHER.cid, id)).toMatchObject({ status: 303 });

			expect(larry.calls).toEqual([]);
			expect(await sheets()).toHaveLength(1);
		});

		it('on a cover, tells the assigned teacher too, with the result', async () => {
			await coverTeacher();
			const id = await teach('X-GC-1', PASSING, { teacherCid: OTHER });

			expect(await filing(OTHER, id)).toMatchObject({ status: 303 });

			expect(messages()).toEqual([
				[STUDENT.cid, expect.objectContaining({ title: 'Your gradesheet for X-GC-1 is ready' })],
				[
					TEACHER.cid,
					expect.objectContaining({
						title: 'Jo Rivera was taught X-GC-1 by Alex Cover',
						description:
							'Alex Cover covered a lesson with your student Jo Rivera and filed its gradesheet.',
						url: link(id),
						fields: [
							{
								name: 'Student',
								value:
									'[Jo Rivera](https://training.flyindycenter.com/students/1000100/enrollments/TRK-1) (1000100)',
								inline: false
							},
							{ name: 'Lesson plan', value: 'X-GC-1 Made-up lesson X-GC-1', inline: false },
							{ name: 'Teacher', value: 'Alex Cover', inline: false },
							{ name: 'Result', value: 'Passed', inline: false },
							{ name: 'Next', value: 'X-GC-2 Made-up lesson X-GC-2', inline: false }
						]
					})
				]
			]);
		});

		it('on a cover for a student who chose email, tells the assigned teacher alone', async () => {
			await coverTeacher();
			await db.update(enrollmentsTable).set({ notificationPreference: 'email' });
			const id = await teach('X-GC-1', PASSING, { teacherCid: OTHER });

			await filing(OTHER, id);

			expect(larry.direct.map((message) => message.cid)).toEqual([TEACHER.cid]);
		});

		it('tells no teacher when the student’s own teacher files', async () => {
			await coverTeacher();
			const id = await teach('X-GC-1', PASSING);

			await filing(TEACHER.cid, id);

			expect(larry.direct.map((message) => message.cid)).toEqual([STUDENT.cid]);
		});

		it('saves and sends the gradesheet all the same when larry is down, and tries no message again', async () => {
			env = { ...env, VATUSA_API_KEY: 'made-up-key', CTRS_SUBMIT: 'live' } as Partial<Env>;
			await coverTeacher();
			larry.refuse('enqueueDirect');
			const id = await teach('X-GC-1', PASSING, { teacherCid: OTHER });

			expect(await filing(OTHER, id)).toMatchObject({
				status: 303,
				location: `/teach?filed=${id}`
			});

			expect((await sheets())[0]).toMatchObject({ id, vatusaRecordId: 70_001 });
			expect(await drafts()).toEqual([]);
			// One try each for the student and the assigned teacher, both refused.
			expect(larry.calls.map((call) => [call.method, call.refused])).toEqual([
				['enqueueDirect', true],
				['enqueueDirect', true]
			]);

			await filing(OTHER, id);
			expect(larry.calls).toHaveLength(2);
		});

		it('saves and sends the gradesheet all the same when the student has no Discord account', async () => {
			larry = fakeLarry({ noAccount: [STUDENT.cid] });
			env = { ...KEYED, LARRY: larry.binding } as unknown as Partial<Env>;
			const id = await teach('X-GC-1', PASSING);

			expect(await filing(TEACHER.cid, id)).toMatchObject({
				status: 303,
				location: `/teach?filed=${id}`
			});

			expect((await sheets())[0]).toMatchObject({ id, vatusaRecordId: 70_001 });
			expect(await drafts()).toEqual([]);
			// Asked once, answered "no account", and not asked again.
			expect(larry.calls.map((call) => [call.method, call.refused])).toEqual([
				['enqueueDirect', false]
			]);
			expect(larry.direct).toEqual([]);
			await filing(TEACHER.cid, id);
			expect(larry.calls).toHaveLength(1);
		});

		it('saves and sends the gradesheet all the same with no larry at all', async () => {
			env = KEYED;
			await coverTeacher();
			const id = await teach('X-GC-1', PASSING, { teacherCid: OTHER });

			expect(await filing(OTHER, id)).toMatchObject({
				status: 303,
				location: `/teach?filed=${id}`
			});

			expect((await sheets())[0]).toMatchObject({ id, vatusaRecordId: 70_001 });
			expect(await drafts()).toEqual([]);
			expect(larry.calls).toEqual([]);
		});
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

	it('stores not passed for an optional task below the minimum, and records no pass', async () => {
		const id = await teach(
			'X-GC-1',
			grades(
				{ 'p1-t1': point(3), 'p1-t2': point(4), 'p1-t3': point(2) },
				{ reasons: { 'p1-t3': 'knowledge' }, comments: { 'p1-t3': 'Misread the made-up strip.' } }
			)
		);
		expect(await filing(TEACHER.cid, id, { next: 'plan-x-gc-1' })).toMatchObject({ status: 303 });

		expect((await sheets())[0]).toMatchObject({ result: 'not-passed' });
		expect(await request()).toMatchObject({ lessonPasses: {}, nextLessonPlanId: 'plan-x-gc-1' });
	});

	it('stores incomplete for a required task not observed, and records no pass', async () => {
		const id = await teach(
			'X-GC-1',
			grades({ 'p1-t1': point(3), 'p1-t2': 'not-observed', 'p1-t3': point(3) })
		);
		expect(await filing(TEACHER.cid, id, { next: 'plan-x-gc-1' })).toMatchObject({ status: 303 });

		expect((await sheets())[0]).toMatchObject({ result: 'incomplete' });
		expect(await request()).toMatchObject({ lessonPasses: {}, nextLessonPlanId: 'plan-x-gc-1' });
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

	it('refuses a request that moved to another status while File ran, with its own message', async () => {
		const id = await teach('X-GC-1', PASSING);
		const reading = routeFetch(cms, vatusa);
		let moved = false;
		// The request moves on after File opened it, as Finish reads the course.
		vi.stubGlobal('fetch', async (...args: Parameters<typeof fetch>) => {
			if (!moved) {
				moved = true;
				await db
					.update(enrollmentsTable)
					.set({ status: 'needs-catp', revision: 1 })
					.where(eq(enrollmentsTable.id, 'req-1'));
			}
			return reading(...args);
		});

		expect(await filing(TEACHER.cid, id)).toEqual({
			status: 409,
			error:
				"Jo Rivera's request moved to Needs CATP while you were teaching, so this lesson can't be filed. Your draft is kept; ask a training admin."
		});
		expect(moved).toBe(true);
		expect(await sheets()).toEqual([]);
		expect(await drafts()).toHaveLength(1);
	});

	describe('a request whose status moved since Finish was opened', () => {
		const MOVED =
			"Jo Rivera's request moved to Rating exam while you were teaching, so this lesson can't be filed. Your draft is kept; ask a training admin.";
		const move = (status: 'rating-exam' | 'needs-catp') =>
			db.update(enrollmentsTable).set({ status }).where(eq(enrollmentsTable.id, 'req-1'));

		it('refuses it, files nothing and keeps the draft, leaving the revision alone', async () => {
			const id = await teach('X-GC-1', PASSING);
			await move('rating-exam');

			expect(await filing(TEACHER.cid, id)).toEqual({ status: 409, error: MOVED });
			expect(await sheets()).toEqual([]);
			expect(await drafts()).toHaveLength(1);
			expect(await request()).toMatchObject({ status: 'rating-exam', revision: 0 });
		});

		it('answers the moved message, not the stale one, when the draft was also saved elsewhere', async () => {
			const id = await teach('X-GC-1', PASSING);
			await saveDraft(
				db,
				{ id, teacherCid: TEACHER.cid, revision: 1, content: { outline: {}, grades: PASSING } },
				NOW
			);
			await move('rating-exam');

			expect(await filing(TEACHER.cid, id)).toEqual({ status: 409, error: MOVED });
			expect(await sheets()).toEqual([]);
		});

		it('files when the status is the one Finish was opened at, even if it is not In Training', async () => {
			await move('needs-catp');
			const id = await teach('X-GC-1', PASSING);

			expect(await filing(TEACHER.cid, id, { status: 'needs-catp' })).toMatchObject({
				status: 303
			});
			expect(await sheets()).toHaveLength(1);
		});

		it('answers the moved message before asking to confirm a backdated start', async () => {
			const later = await teach(
				'X-GC-1',
				grades(
					{ 'p1-t1': point(3), 'p1-t2': point(1) },
					{ reasons: { 'p1-t2': 'skill' }, comments: { 'p1-t2': 'Crossed the hold line.' } }
				)
			);
			await filing(TEACHER.cid, later, { next: 'plan-x-gc-1' });
			const earlier = await teach('X-GC-1', PASSING);
			const start = '2026-11-11T15:00:00.000Z';
			// Without the move, this start asks for a confirm.
			expect(await filing(TEACHER.cid, earlier, { start })).toMatchObject({ status: 409 });
			expect(await filing(TEACHER.cid, earlier, { start })).toHaveProperty('confirm');

			await move('rating-exam');
			expect(await filing(TEACHER.cid, earlier, { start, confirmed: `${later}:neutral` })).toEqual({
				status: 409,
				error: MOVED
			});
			expect(await filing(TEACHER.cid, earlier, { start })).toEqual({
				status: 409,
				error: MOVED
			});
			expect(await sheets()).toHaveLength(1);
			expect(await drafts()).toHaveLength(1);
		});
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

		it('lists an empty duration, with its own line too', async () => {
			const { toFix, problems } = await refused(PASSING, { duration: '' });
			expect(toFix).toEqual([
				{
					field: 'duration',
					label: 'Duration',
					message: 'Write it as hours and minutes, such as 1:30.'
				}
			]);
			expect(problems.duration).toBe('Write it as hours and minutes, such as 1:30.');
		});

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

		it('refuses a gradesheet too long for VATUSA, by how many bytes its notes are over', async () => {
			// The longest general comments that fit, from how far 70,000 letters are over.
			const far = await refused(PASSING, { generalComments: 'x'.repeat(70_000) });
			const by =
				/^This is too long for VATUSA by about (\d,\d{3}) characters\. Shorten the comments\.$/;
			const FITS =
				70_000 - Number(by.exec((far as { error?: string }).error ?? '')?.[1].replace(',', ''));
			expect(FITS).toBeGreaterThan(60_000);
			await db.delete(lessonDraftsTable);

			const fits = await filing(TEACHER.cid, await teach('X-GC-1', PASSING), {
				generalComments: 'x'.repeat(FITS)
			});
			expect(fits.status).toBe(303);
			await db.delete(gradesheetsTable);

			const over = await refused(PASSING, { generalComments: 'x'.repeat(FITS + 1) });
			expect(over).toMatchObject({
				error: 'This is too long for VATUSA by about 1 characters. Shorten the comments.'
			});
			await db.delete(lessonDraftsTable);

			// An accented letter is one character and two bytes.
			const accented = await refused(PASSING, { generalComments: 'é'.repeat(FITS) });
			expect(accented).toMatchObject({
				error: `This is too long for VATUSA by about ${FITS.toLocaleString('en-US')} characters. Shorten the comments.`
			});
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

	it('takes the Start typed in', async () => {
		const id = await teach('X-GC-1', PASSING);
		await filing(TEACHER.cid, id, { start: '2026-11-18T15:00:00.000Z' });
		expect((await sheets())[0].startedAt).toEqual(new Date('2026-11-18T15:00:00.000Z'));
	});

	it('copies the edition’s number from the edition read, when the request kept none', async () => {
		await db.update(enrollmentsTable).set({ editionNumber: null });
		const id = await teach('X-GC-1', PASSING);
		await filing(TEACHER.cid, id);
		expect((await sheets())[0]).toMatchObject({ editionId: 'x-gc-v1', editionNumber: 1 });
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

		it('keeps a blank required task already met as a hidden line naming the first gradesheet, and passes on the earlier grade', async () => {
			const first = await firstLesson();
			const id = await teach('X-GC-1', grades({ 'p1-t2': point(3) }));

			const data = await loadAs(TEACHER.cid, id);
			expect(data.filed).toHaveLength(1);

			expect(await filing(TEACHER.cid, id)).toMatchObject({ status: 303 });
			const sheet = (await sheets()).find((row) => row.id === id)!;
			// The optional task, met before and blank now, is left out.
			expect(sheet.lines).toEqual([
				{
					taskId: 'p1-t1',
					number: '1.1',
					name: 'Taxi a made-up aircraft',
					required: true,
					mark: null,
					metBy: first
				},
				{
					taskId: 'p1-t2',
					number: '1.2',
					name: 'Hold a made-up aircraft',
					required: true,
					mark: point(3),
					reason: null,
					comment: ''
				}
			]);
			expect(sheet.result).toBe('passed');
			expect(await request()).toMatchObject({ lessonPasses: { 'plan-x-gc-1': id } });
		});

		it('sends VATUSA no hidden line', async () => {
			env = { ...ENV, VATUSA_API_KEY: 'made-up-key', CTRS_SUBMIT: 'live' } as Partial<Env>;
			await firstLesson();
			const id = await teach('X-GC-1', grades({ 'p1-t2': point(3) }));
			expect(await filing(TEACHER.cid, id)).toMatchObject({ status: 303 });

			const notes = vatusa.sent('file').at(-1)!.form.notes;
			expect(notes).toContain('1.2 Hold a made-up aircraft: 3 Steady');
			expect(notes).not.toContain('Taxi a made-up aircraft');
			expect(notes).not.toContain('Not observed');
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

		it('keeps a pass with the gradesheet that first earned it when a lesson with an earlier Start passes too', async () => {
			const first = await teach('X-GC-1', PASSING);
			await filing(TEACHER.cid, first);
			expect(await request()).toMatchObject({ lessonPasses: { 'plan-x-gc-1': first } });

			// Taught before the first, typed in afterwards: worked out afresh, the pass would be this one's.
			const typedIn = await teach('X-GC-1', PASSING);
			expect(
				await filing(TEACHER.cid, typedIn, { start: '2026-11-12T15:00:00.000Z' })
			).toMatchObject({ status: 303 });

			expect((await sheets()).find((row) => row.id === typedIn)!.result).toBe('passed');
			expect(await request()).toMatchObject({ lessonPasses: { 'plan-x-gc-1': first } });
		});
	});

	describe('a start typed in before a lesson already filed', () => {
		const sheet = async (id: string) => (await sheets()).find((row) => row.id === id)!;
		const EARLIER = '2026-11-11T15:00:00.000Z';

		beforeEach(() => {
			env = { ...ENV, VATUSA_API_KEY: 'made-up-key', CTRS_SUBMIT: 'live' } as Partial<Env>;
		});

		it('makes a not-passed lesson a neutral repeat once the plan is passed before it, and puts its VATUSA record behind', async () => {
			const later = await teach(
				'X-GC-1',
				grades(
					{ 'p1-t1': point(3), 'p1-t2': point(1) },
					{ reasons: { 'p1-t2': 'skill' }, comments: { 'p1-t2': 'Crossed the hold line.' } }
				)
			);
			await filing(TEACHER.cid, later, { next: 'plan-x-gc-1' });
			expect(await sheet(later)).toMatchObject({ result: 'not-passed', vatusaRecordId: 70_001 });

			// An older lesson, typed in afterwards with its own start.
			const earlier = await teach('X-GC-1', PASSING);
			// Finish is given what the later lesson reads now, to say what would change.
			expect(await loadAs(TEACHER.cid, earlier)).toMatchObject({
				stored: [{ id: later, planCode: 'X-GC-1', result: 'not-passed' }],
				passes: {}
			});

			// Not confirmed, or confirmed for another change: nothing is filed and the draft stays.
			expect(await filing(TEACHER.cid, earlier, { start: EARLIER })).toEqual({
				status: 409,
				confirm: `${later}:neutral`
			});
			expect(
				await filing(TEACHER.cid, earlier, { start: EARLIER, confirmed: `${later}:passed` })
			).toEqual({ status: 409, confirm: `${later}:neutral` });
			expect(await sheets()).toHaveLength(1);
			expect(await drafts()).toHaveLength(1);
			expect(await sheet(later)).toMatchObject({ result: 'not-passed', vatusaUpdateSince: null });
			expect((await request()).lessonPasses).toEqual({});

			expect(
				await filing(TEACHER.cid, earlier, { start: EARLIER, confirmed: `${later}:neutral` })
			).toMatchObject({ status: 303 });

			expect(await sheet(earlier)).toMatchObject({ result: 'passed', vatusaUpdateSince: null });
			expect(await sheet(later)).toMatchObject({
				result: 'neutral',
				revision: 0,
				vatusaUpdateSince: NOW
			});
			expect(await request()).toMatchObject({
				lessonPasses: { 'plan-x-gc-1': earlier },
				revision: 2
			});
		});

		it('passes an incomplete lesson once the task it lacked is met before it, and keeps that pass', async () => {
			const later = await teach('X-GC-1', grades({ 'p1-t1': point(3), 'p1-t2': 'not-observed' }));
			await filing(TEACHER.cid, later, { next: 'plan-x-gc-1' });
			expect(await sheet(later)).toMatchObject({ result: 'incomplete' });
			expect((await request()).lessonPasses).toEqual({});

			const earlier = await teach(
				'X-GC-1',
				grades(
					{ 'p1-t1': point(1), 'p1-t2': point(3) },
					{ reasons: { 'p1-t1': 'knowledge' }, comments: { 'p1-t1': 'Forgot the route.' } }
				)
			);
			// The plan is passed by the later lesson once this is filed, so the next plan is on offer.
			expect(
				await filing(TEACHER.cid, earlier, {
					start: EARLIER,
					next: 'plan-x-gc-2',
					confirmed: `${later}:passed`
				})
			).toMatchObject({ status: 303 });

			expect(await sheet(earlier)).toMatchObject({ result: 'not-passed' });
			expect(await sheet(later)).toMatchObject({ result: 'passed', vatusaUpdateSince: NOW });
			expect((await request()).lessonPasses).toEqual({ 'plan-x-gc-1': later });
		});

		it('leaves the other lessons’ records alone in test mode, and when no result changes', async () => {
			const first = await teach('X-GC-1', PASSING);
			await filing(TEACHER.cid, first);
			const typedIn = await teach('X-GC-1', PASSING);
			// Nothing changes, so nothing is asked.
			expect(await filing(TEACHER.cid, typedIn, { start: EARLIER })).toMatchObject({ status: 303 });
			expect(await sheet(first)).toMatchObject({ result: 'passed', vatusaUpdateSince: null });
		});

		it('never takes a pass away: the lesson that earned it turns incomplete, the plan stays passed', async () => {
			// The first meets task 1 and not task 2; the repeat leaves task 1 to it and passes.
			const first = await teach(
				'X-GC-1',
				grades(
					{ 'p1-t1': point(3), 'p1-t2': point(1) },
					{ reasons: { 'p1-t2': 'skill' }, comments: { 'p1-t2': 'Crossed the hold line.' } }
				)
			);
			await filing(TEACHER.cid, first, { start: '2026-11-10T15:00:00.000Z', next: 'plan-x-gc-1' });
			const repeat = await teach('X-GC-1', grades({ 'p1-t2': point(3) }));
			await filing(TEACHER.cid, repeat);
			expect((await request()).lessonPasses).toEqual({ 'plan-x-gc-1': repeat });

			// Started between the two, it grades task 1 below the minimum.
			const between = await teach(
				'X-GC-1',
				grades(
					{ 'p1-t1': point(1), 'p1-t2': point(3) },
					{ reasons: { 'p1-t1': 'knowledge' }, comments: { 'p1-t1': 'Forgot the route.' } }
				)
			);
			expect(
				await filing(TEACHER.cid, between, {
					start: EARLIER,
					next: 'plan-x-gc-1',
					confirmed: `${repeat}:incomplete`
				})
			).toMatchObject({ status: 303 });

			expect(await sheet(repeat)).toMatchObject({ result: 'incomplete' });
			expect((await request()).lessonPasses).toEqual({ 'plan-x-gc-1': repeat });

			// A lesson after the one that earned the pass falls short: a neutral repeat, as after any pass.
			const after = await teach(
				'X-GC-1',
				grades(
					{ 'p1-t1': point(3), 'p1-t2': point(1) },
					{ reasons: { 'p1-t2': 'skill' }, comments: { 'p1-t2': 'Crossed the hold line.' } }
				)
			);
			expect(
				await filing(TEACHER.cid, after, { start: '2026-11-20T15:30:00.000Z', next: 'plan-x-gc-1' })
			).toMatchObject({ status: 303 });
			expect(await sheet(after)).toMatchObject({ result: 'neutral' });
			expect(await sheet(repeat)).toMatchObject({ result: 'incomplete' });
			expect((await request()).lessonPasses).toEqual({ 'plan-x-gc-1': repeat });
		});
	});

	it('keeps only the new course’s plans in the passes when filing after Change course', async () => {
		const old = await teach('X-GC-1', PASSING);
		await filing(TEACHER.cid, old);
		expect((await request()).lessonPasses).toEqual({ 'plan-x-gc-1': old });

		// Changed to another course: the passes were cleared, the gradesheet stays as a record.
		await db
			.update(enrollmentsTable)
			.set({ course: 'S-LC', lessonPasses: {}, revision: 5 })
			.where(eq(enrollmentsTable.id, 'req-1'));
		const fresh = await teach('X-GC-2', grades({ 'p2-t1': point(3), 'p2-t2': point(3) }));

		expect(await filing(TEACHER.cid, fresh, { next: 'plan-x-gc-3' })).toMatchObject({
			status: 303
		});

		expect((await request()).lessonPasses).toEqual({ 'plan-x-gc-2': fresh });
		expect(await sheets()).toHaveLength(2);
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

describe('/teach/lesson/[id]/finish ending the course', () => {
	let trk: ReturnType<typeof fakeBoard>;
	/** X-GC-3 with every task at or above the minimum. */
	const PASSING_3 = grades({ 'p3-t1': point(3), 'p3-t2': point(3) });
	/** Late on the 20th, facility time: the 21st in Zulu. */
	const LATE = '2026-11-21T02:00:00.000Z';

	/** Identity knows both teachers' initials; TRK holds the card In Training. */
	function services(status = 'In Training') {
		trk = fakeBoard({ 'TRK-1': { status } });
		const users = usersWithInitials({ [TEACHER.cid]: TEACHER.initials, [OTHER]: 'AC' });
		vi.stubGlobal('fetch', identityBeside(routeFetch(cms, vatusa, trk), { users }).fetch);
	}

	beforeEach(async () => {
		env = {
			...ENV,
			...IDENTITY_ENV,
			...JIRA_ENV,
			VATUSA_API_KEY: 'made-up-key',
			CTRS_SUBMIT: 'live'
		} as unknown as Partial<Env>;
		services();
		// X-GC-1 and X-GC-2 passed earlier: X-GC-3 is the last to pass.
		await db.update(enrollmentsTable).set({
			lessonPasses: { 'plan-x-gc-1': 'sheet-a', 'plan-x-gc-2': 'sheet-b' }
		});
	});

	async function lastLesson(teacherCid = TEACHER.cid) {
		return teach('X-GC-3', PASSING_3, { teacherCid, startedAt: new Date(LATE) });
	}
	const END = { next: 'end:rating-exam', start: LATE };

	it('offers the assigned teacher the course’s ending, and tells them of no one else', async () => {
		vi.setSystemTime(new Date('2026-11-21T03:00:00Z'));
		const id = await lastLesson();
		const data = (await loadAs(TEACHER.cid, id)) as Loaded & {
			endings: string[];
			assignedTeacher: string | null;
		};
		expect(data.endings).toEqual(['rating-exam']);
		expect(data.assignedTeacher).toBeNull();
	});

	it('recommends for the rating exam: files it with ots_status 3 and moves the card, dated the lesson’s facility day', async () => {
		vi.setSystemTime(new Date('2026-11-21T03:00:00Z'));
		const id = await lastLesson();

		expect(await filing(TEACHER.cid, id, END)).toMatchObject({
			status: 303,
			location: `/teach?filed=${id}`
		});

		expect((await sheets())[0]).toMatchObject({
			result: 'passed',
			endsCourse: 'rating-exam',
			nextLessonPlanId: null,
			cardMovedAt: new Date('2026-11-21T03:00:00Z'),
			cardRefusedAt: null,
			cardMessage: null
		});
		expect(vatusa.sent('file')[0].form).toMatchObject({ ots_status: '3' });
		expect(trk.moves()).toEqual([expect.objectContaining({ issue: 'TRK-1', to: 'Rating Exam' })]);
		expect(trk.writes('TRK-1')).toContainEqual({ [JIRA_FIELDS.trainingCompleted]: '2026-11-20' });
		expect(await request()).toMatchObject({ status: 'rating-exam', nextLessonPlanId: null });
	});

	it('ends the course at Audit for a student who already holds the rating, with no exam offered', async () => {
		vi.setSystemTime(new Date('2026-11-21T03:00:00Z'));
		await db
			.update(rosterMembersTable)
			.set({ rating: 2, ratingShort: 'S1' })
			.where(eq(rosterMembersTable.cid, STUDENT.cid));
		const id = await lastLesson();
		const data = (await loadAs(TEACHER.cid, id)) as Loaded & { endings: string[] };
		expect(data.endings).toEqual(['certification-update']);

		expect(await filing(TEACHER.cid, id, { ...END, next: 'end:training-complete' })).toMatchObject({
			status: 303
		});

		expect((await sheets())[0]).toMatchObject({ endsCourse: 'certification-update' });
		expect(vatusa.sent('file')[0].form).toMatchObject({ ots_status: '0' });
		expect(trk.moves()).toEqual([expect.objectContaining({ issue: 'TRK-1', to: 'Audit' })]);
		expect(await request()).toMatchObject({ status: 'certification-update' });
	});

	it('marks training complete on a course with no exam: ots_status 0, and the card to Audit', async () => {
		vi.setSystemTime(new Date('2026-11-21T03:00:00Z'));
		await db.update(enrollmentsTable).set({ course: 'A-GC' });
		const id = await lastLesson();
		const data = (await loadAs(TEACHER.cid, id)) as Loaded & { endings: string[] };
		expect(data.endings).toEqual(['certification-update']);

		expect(await filing(TEACHER.cid, id, { ...END, next: 'end:training-complete' })).toMatchObject({
			status: 303
		});

		expect((await sheets())[0]).toMatchObject({ endsCourse: 'certification-update' });
		expect(vatusa.sent('file')[0].form).toMatchObject({ ots_status: '0' });
		expect(trk.moves()).toEqual([expect.objectContaining({ issue: 'TRK-1', to: 'Audit' })]);
	});

	it('counts the plans placing credited as passed: the last lesson ends the course and moves the card', async () => {
		vi.setSystemTime(new Date('2026-11-21T03:00:00Z'));
		await db.update(enrollmentsTable).set({
			lessonPasses: { 'plan-x-gc-1': 'sheet-a' },
			creditedPlanIds: ['plan-x-gc-2']
		});
		const id = await lastLesson();
		const data = (await loadAs(TEACHER.cid, id)) as Loaded & { endings: string[] };
		expect(data.endings).toEqual(['rating-exam']);

		expect(await filing(TEACHER.cid, id, END)).toMatchObject({ status: 303 });
		expect((await sheets())[0]).toMatchObject({ endsCourse: 'rating-exam' });
		expect(trk.moves()).toEqual([expect.objectContaining({ issue: 'TRK-1', to: 'Rating Exam' })]);
	});

	it('ends the course on a lesson that falls short, when its earlier start passes the last plan by a lesson already filed', async () => {
		vi.setSystemTime(new Date('2026-11-21T03:00:00Z'));
		// Filed first: incomplete, its second task not observed.
		const later = await teach('X-GC-3', grades({ 'p3-t1': point(3), 'p3-t2': 'not-observed' }), {
			startedAt: new Date(LATE)
		});
		await filing(TEACHER.cid, later, { start: LATE, next: 'plan-x-gc-3' });
		expect((await sheets())[0]).toMatchObject({ result: 'incomplete', endsCourse: null });

		// Typed in with a start before it: it meets that task and falls short on the first.
		const earlier = await teach(
			'X-GC-3',
			grades(
				{ 'p3-t1': point(1), 'p3-t2': point(3) },
				{ reasons: { 'p3-t1': 'knowledge' }, comments: { 'p3-t1': 'Forgot the route.' } }
			),
			{ startedAt: new Date(LATE) }
		);
		expect(
			await filing(TEACHER.cid, earlier, {
				next: 'end:rating-exam',
				start: '2026-11-19T15:00:00.000Z',
				confirmed: `${later}:passed`
			})
		).toMatchObject({ status: 303 });

		const filed = await sheets();
		expect(filed.find((row) => row.id === earlier)).toMatchObject({
			result: 'not-passed',
			endsCourse: 'rating-exam'
		});
		expect(filed.find((row) => row.id === later)).toMatchObject({ result: 'passed' });
		expect((await request()).lessonPasses).toMatchObject({ 'plan-x-gc-3': later });
		expect(trk.moves()).toEqual([expect.objectContaining({ issue: 'TRK-1', to: 'Rating Exam' })]);
	});

	it('refuses an ending while a lesson plan is still to pass, and files and moves nothing', async () => {
		vi.setSystemTime(new Date('2026-11-21T03:00:00Z'));
		await db.update(enrollmentsTable).set({ lessonPasses: { 'plan-x-gc-1': 'sheet-a' } });
		const id = await lastLesson();

		expect(await filing(TEACHER.cid, id, END)).toMatchObject({
			status: 400,
			problems: { next: 'Choose a lesson.' }
		});
		expect(await sheets()).toEqual([]);
		expect(trk.moves()).toEqual([]);
	});

	it('offers a cover no ending, names who can, and refuses one sent', async () => {
		vi.setSystemTime(new Date('2026-11-21T03:00:00Z'));
		await db.insert(teachersTable).values({ cid: OTHER, roles: ['MTR'] });
		await db
			.insert(rosterMembersTable)
			.values(rosterMember({ cid: OTHER, firstName: 'Alex', lastName: 'Cover' }));
		const id = await lastLesson(OTHER);

		const data = (await loadAs(OTHER, id)) as Loaded & {
			endings: string[];
			courseEndings: string[];
			assignedTeacher: string | null;
		};
		expect(data.endings).toEqual([]);
		expect(data.courseEndings).toEqual(['rating-exam']);
		expect(data.assignedTeacher).toBe('Sam Teacher');

		expect(await filing(OTHER, id, END)).toMatchObject({
			status: 400,
			problems: { next: 'Choose a lesson.' }
		});
		expect(await sheets()).toEqual([]);
		expect(trk.moves()).toEqual([]);
	});

	it.each([
		['the held CID’s teacher, not the pair’s first holder', NEWER_TEACHER.cid, 'Nia Newer'],
		['the pair’s first holder where no CID is held', null, 'Sam Teacher']
	])('names to a cover %s', async (_, held, name) => {
		vi.setSystemTime(new Date('2026-11-21T03:00:00Z'));
		await seedStudent(db, {
			member: null,
			request: null,
			teacher: { cid: NEWER_TEACHER.cid, initials: TEACHER.initials },
			teacherMember: { firstName: NEWER_TEACHER.firstName, lastName: NEWER_TEACHER.lastName }
		});
		await db.update(enrollmentsTable).set({ teacherCid: held });
		await db.insert(teachersTable).values({ cid: OTHER, roles: ['MTR'] });
		await db
			.insert(rosterMembersTable)
			.values(rosterMember({ cid: OTHER, firstName: 'Alex', lastName: 'Cover' }));
		const users = usersWithInitials({
			[TEACHER.cid]: TEACHER.initials,
			[NEWER_TEACHER.cid]: TEACHER.initials,
			[OTHER]: 'AC'
		});
		vi.stubGlobal('fetch', identityBeside(routeFetch(cms, vatusa), { users }).fetch);
		const id = await lastLesson(OTHER);

		const data = (await loadAs(OTHER, id)) as Loaded & { assignedTeacher: string | null };

		expect(data.assignedTeacher).toBe(name);
	});

	it('keeps the move on the gradesheet with Jira’s message when Jira refuses it, and sends the teacher on', async () => {
		vi.setSystemTime(new Date('2026-11-21T03:00:00Z'));
		trk.refuseMoves('Made-up workflow refusal');
		const id = await lastLesson();

		expect(await filing(TEACHER.cid, id, END)).toMatchObject({ status: 303 });

		const [sheet] = await sheets();
		expect(sheet).toMatchObject({
			endsCourse: 'rating-exam',
			cardMovedAt: null,
			cardRefusedAt: new Date('2026-11-21T03:00:00Z')
		});
		expect(sheet.cardMessage).toContain('Made-up workflow refusal');
		expect(vatusa.sent('file')).toHaveLength(1);
	});

	it('moves the card all the same when VATUSA is down', async () => {
		vi.setSystemTime(new Date('2026-11-21T03:00:00Z'));
		vatusa.answer('file', 'down');
		const id = await lastLesson();

		expect(await filing(TEACHER.cid, id, END)).toMatchObject({ status: 303 });

		expect((await sheets())[0]).toMatchObject({
			vatusaRecordId: null,
			vatusaMessage: 'VATUSA did not answer.',
			cardMovedAt: new Date('2026-11-21T03:00:00Z')
		});
		expect(trk.moves()).toEqual([expect.objectContaining({ to: 'Rating Exam' })]);
	});

	it('moves nothing in test mode, and marks the move as a test', async () => {
		vi.setSystemTime(new Date('2026-11-21T03:00:00Z'));
		env = { ...env, CTRS_SUBMIT: 'test' } as unknown as Partial<Env>;
		const id = await lastLesson();

		expect(await filing(TEACHER.cid, id, END)).toMatchObject({ status: 303 });

		expect((await sheets())[0]).toMatchObject({
			endsCourse: 'rating-exam',
			cardMovedAt: null,
			cardTestAt: new Date('2026-11-21T03:00:00Z')
		});
		expect(trk.calls).toEqual([]);
	});
});

describe('/teach/lesson/[id]/finish position, by where the lesson was taught', () => {
	/** The catalogue with one position's callsign changed, or retired. */
	const catalogueWith = (id: string, change: { callsign?: string; retired?: boolean }) => {
		const catalogue = fakeCatalogue();
		return {
			...catalogue,
			positions: catalogue.positions.map((p) => (p.id === id ? { ...p, ...change } : p))
		};
	};
	/** X-GC with its first plan's scenarios on these student positions. */
	const editionOn = (studentPositions: string[]) => {
		const ed = edition();
		const plan = ed.modules[0].lessonPlans[0];
		const [first] = plan.scenarios;
		plan.scenarios = studentPositions.map((studentPosition, i) => ({
			...first,
			id: `plan-x-gc-1-s${i + 1}`,
			studentPosition
		}));
		return ed;
	};
	const serve = (
		vatsim: ReturnType<typeof fakeVatsim>,
		options: Parameters<typeof fakeCms>[0] = { editions: [edition()] }
	) => vi.stubGlobal('fetch', routeFetch(fakeCms(options), vatsim));
	const position = async (id: string) => (await loadAs(TEACHER.cid, id)).position;

	describe('in the sweatbox', () => {
		it('is the scenario’s student position, its middle part dropped, with no call to VATSIM', async () => {
			const vatsim = fakeVatsim({ connected: { [STUDENT.cid]: 'XXX_TWR' } });
			serve(vatsim, {
				editions: [edition()],
				catalogue: catalogueWith('pos-xxx-gnd', { callsign: 'XXX_1_GND' })
			});
			expect(await position(await teach('X-GC-1', PASSING))).toBe('XXX_GND');
			expect(vatsim.calls).toEqual([]);
		});

		it('is empty when the scenario’s position isn’t offered', async () => {
			serve(fakeVatsim(), {
				editions: [edition()],
				catalogue: catalogueWith('pos-xxx-gnd', { retired: true })
			});
			expect(await position(await teach('X-GC-1', PASSING))).toBeNull();
		});
	});

	describe('live', () => {
		const live = () => teach('X-GC-1', PASSING, { location: 'live' });
		const session = (callsign: string, end: string) => ({
			callsign,
			start: '2026-11-20T12:00:00Z',
			end
		});

		it('is the student’s connection, from VATSIM’s member status, its middle part dropped', async () => {
			const vatsim = fakeVatsim({
				connected: { [STUDENT.cid]: 'XXX_1_TWR' },
				sessions: { [STUDENT.cid]: [session('XXX_GND', '2026-11-20T14:30:00Z')] }
			});
			serve(vatsim);
			expect(await position(await live())).toBe('XXX_TWR');
			expect(vatsim.calls.map((call) => [call.read, call.cid])).toEqual([['status', STUDENT.cid]]);
		});

		it('is empty for a connection that isn’t offered, without falling back to a session', async () => {
			const vatsim = fakeVatsim({
				connected: { [STUDENT.cid]: 'YYY_CTR' },
				sessions: { [STUDENT.cid]: [session('XXX_GND', '2026-11-20T14:30:00Z')] }
			});
			serve(vatsim);
			expect(await position(await live())).toBeNull();
			expect(vatsim.calls.map((call) => call.read)).toEqual(['status']);
		});

		it('is their last finished session when they are offline and it ended within an hour of the lesson', async () => {
			// The lesson ran 15:00 to 16:10.
			for (const end of ['2026-11-20T14:00:00Z', '2026-11-20T15:40:00Z']) {
				const vatsim = fakeVatsim({
					sessions: {
						[STUDENT.cid]: [session('XXX_2_GND', end), session('XXX_TWR', '2026-11-19T15:30:00Z')]
					}
				});
				serve(vatsim);
				expect(await position(await live())).toBe('XXX_GND');
				expect(vatsim.calls.map((call) => call.read)).toEqual(['status', 'atc']);
				await db.delete(lessonDraftsTable);
			}
		});

		it('is empty when the last session ended more than an hour before the lesson', async () => {
			serve(
				fakeVatsim({ sessions: { [STUDENT.cid]: [session('XXX_GND', '2026-11-20T13:59:00Z')] } })
			);
			expect(await position(await live())).toBeNull();
		});

		it('is their last session when it ended exactly an hour after Finish opened', async () => {
			// Finish opens at 16:10, which is the lesson's end here.
			serve(
				fakeVatsim({ sessions: { [STUDENT.cid]: [session('XXX_GND', '2026-11-20T17:10:00Z')] } })
			);
			expect(await position(await live())).toBe('XXX_GND');
		});

		it('is empty when the last session ended more than an hour after Finish opened', async () => {
			serve(
				fakeVatsim({ sessions: { [STUDENT.cid]: [session('XXX_GND', '2026-11-20T17:10:01Z')] } })
			);
			expect(await position(await live())).toBeNull();
		});

		it('is empty when the last session isn’t on a position offered, or there is none', async () => {
			serve(
				fakeVatsim({ sessions: { [STUDENT.cid]: [session('YYY_GND', '2026-11-20T15:40:00Z')] } })
			);
			expect(await position(await live())).toBeNull();
			await db.delete(lessonDraftsTable);

			serve(fakeVatsim());
			expect(await position(await live())).toBeNull();
		});

		it('is empty for a lesson Finish has no end for, started a day or more ago', async () => {
			serve(
				fakeVatsim({ sessions: { [STUDENT.cid]: [session('XXX_GND', '2026-11-18T15:30:00Z')] } })
			);
			const id = await teach('X-GC-1', PASSING, {
				location: 'live',
				startedAt: new Date('2026-11-18T15:00:00Z')
			});
			const data = await loadAs(TEACHER.cid, id);
			expect(data.duration).toBe('');
			expect(data.position).toBeNull();
		});

		it.each([
			['is down', 'down' as const],
			['answers 500', 500]
		])('is empty, and Finish still opens, when VATSIM %s', async (_name, failure) => {
			const vatsim = fakeVatsim({
				connected: { [STUDENT.cid]: 'XXX_TWR' },
				sessions: { [STUDENT.cid]: [session('XXX_GND', '2026-11-20T15:40:00Z')] }
			});
			vatsim.fail(failure);
			serve(vatsim);
			const data = await loadAs(TEACHER.cid, await live());
			expect(data.position).toBeNull();
			expect(data.positions).toContain('XXX_TWR');
			// Whether they are connected isn't known, so no session is read.
			expect(vatsim.calls.map((call) => call.read)).toEqual(['status']);
		});

		it('is empty when they are offline and their sessions can’t be read', async () => {
			const vatsim = fakeVatsim({
				sessions: { [STUDENT.cid]: [session('XXX_GND', '2026-11-20T15:40:00Z')] }
			});
			vatsim.fail('down', (call) => call.read === 'atc');
			serve(vatsim);
			expect(await position(await live())).toBeNull();
		});
	});

	describe('in the classroom', () => {
		const classroom = () => teach('X-GC-1', PASSING, { location: 'classroom' });

		it('is ZID_ and the type when the plan’s scenarios all have one type, with no call to VATSIM', async () => {
			const vatsim = fakeVatsim({ connected: { [STUDENT.cid]: 'XXX_TWR' } });
			serve(vatsim, { editions: [editionOn(['pos-xxx-gnd', 'pos-xxx-gnd'])] });
			expect(await position(await classroom())).toBe('ZID_GND');
			expect(vatsim.calls).toEqual([]);
		});

		it('is empty when the scenarios have more than one type', async () => {
			serve(fakeVatsim(), { editions: [editionOn(['pos-xxx-gnd', 'pos-xxx-twr'])] });
			expect(await position(await classroom())).toBeNull();
		});

		it('is empty when the plan has no scenarios, or one on a position the catalogue lacks', async () => {
			serve(fakeVatsim(), { editions: [editionOn([])] });
			expect(await position(await classroom())).toBeNull();
			await db.delete(lessonDraftsTable);

			serve(fakeVatsim(), { editions: [editionOn(['pos-xxx-gnd', 'pos-made-up'])] });
			expect(await position(await classroom())).toBeNull();
		});
	});
});
