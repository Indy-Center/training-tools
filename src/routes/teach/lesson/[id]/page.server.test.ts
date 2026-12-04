import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import type { Database } from '$lib/server/db';
import { testDb } from '$lib/server/test-db';
import { cmsCopiesTable } from '$lib/db/schema/cms-copies';
import { enrollmentsTable } from '$lib/db/schema/enrollments';
import { shownLines } from '$lib/db/schema/gradesheets';
import { lessonDraftsTable } from '$lib/db/schema/lessons';
import { teachersTable, teacherQualificationsTable } from '$lib/db/schema/teachers';
import { isGraded } from '$lib/grading';
import { planAsStarted } from '$lib/lesson-draft';
import { startDraft } from '$lib/server/lessons/drafts';
import { CMS_ENV, fakeCms, fakeEdition } from '$lib/testing/cms';
import { routeFetch } from '$lib/testing/fetch';
import { testSession } from '$lib/testing/identity';
import { describeNamedActions } from '$lib/testing/named-actions';
import { seedGradesheet, seedStudent, STUDENT, TEACHER } from '$lib/testing/seed';
import { actions, load } from './+page.server';

/**
 * A lesson being taught, as each reader: its load, its save and Discard, on
 * the in-memory D1 with the CMS faked at `fetch`. Every person and edition is
 * made up.
 */

describeNamedActions('/teach/lesson/[id]', actions, ['save', 'discard']);

const ENV = CMS_ENV as unknown as Partial<Env>;
const OTHER = '1000002';
const STALE = 'This lesson was changed in another tab. Reload to carry on.';
const STARTED = new Date('2026-11-20T15:00:00Z');
const NONE = { marks: {}, reasons: {}, comments: {} };
const T1 = 'plan-x-gc-2-t1';

let db: Database;
let cms: ReturnType<typeof fakeCms>;
let draftId: string;

/** Start the assigned teacher's sweatbox lesson on X-GC-2, from the edition as the CMS has it now. */
async function start(teacherCid = TEACHER.cid) {
	const edition = fakeEdition();
	const { draft } = await startDraft(
		db,
		{
			enrollmentId: 'req-1',
			teacherCid,
			setup: {
				planId: 'plan-x-gc-2',
				location: 'sweatbox',
				scenarioId: 'plan-x-gc-2-s1',
				difficulty: 'easy'
			},
			editionUpdatedAt: edition.version.updatedAt,
			planAsStarted: planAsStarted(edition, 'plan-x-gc-2')
		},
		STARTED
	);
	return draft.id;
}

beforeEach(async () => {
	db = testDb();
	vi.spyOn(console, 'error').mockImplementation(() => {});
	vi.spyOn(console, 'warn').mockImplementation(() => {});
	cms = fakeCms();
	vi.stubGlobal('fetch', routeFetch(cms));
	await seedStudent(db, {
		request: { status: 'in-training', editionId: 'x-gc-v1', editionNumber: 1 }
	});
	draftId = await start();
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

function event(cid: string, id = draftId, form?: Record<string, string>) {
	const url = new URL(`https://training.example.com/teach/lesson/${id}`);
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
	draft: { id: string; revision: number; content: unknown; startedAt: string; location: string };
	student: { cid: string; name: string; course: string };
	plan: { code: string; title: string; time: number | null; minimum: string | null };
	changes: string[];
	scale: { label: string }[];
	minimumPosition: number | null;
	areas: { number: string; name: string | null; rows: { number: string }[] }[];
	tasks: {
		id: string;
		rowId: string;
		name: string;
		required: boolean;
		statements: { knowledge: string; skill: string };
	}[];
	earlier: { repeat: boolean; metBefore: string[] };
	outline: { id: string; label: string }[];
	resources: { title: string; note: string }[];
	scenario: {
		name: string;
		difficulty: string | null;
		studentPosition: string | null;
		teacherPosition: string | null;
		events: { id: string }[];
	} | null;
};

const loadAs = async (cid: string, id?: string) =>
	(await load(event(cid, id) as unknown as Parameters<typeof load>[0])) as Loaded;

const saveAs = (
	cid: string,
	revision: number,
	outline: Record<string, boolean>,
	id?: string,
	grades?: unknown
) =>
	actions.save(
		event(cid, id, {
			revision: String(revision),
			content: JSON.stringify({ outline, grades })
		}) as unknown as Parameters<typeof actions.save>[0]
	);

/** A grade below X-GC-2's minimum (its second point) on its first task, with its reason and comment. */
const LOW = {
	marks: { [T1]: { position: 1, number: 1, label: 'Not yet' } },
	reasons: { [T1]: 'knowledge' },
	comments: { [T1]: 'Mixed up the parts of a clearance.' }
};

const discardAs = (cid: string, id?: string) =>
	actions.discard(event(cid, id) as unknown as Parameters<typeof actions.discard>[0]);

const thrown = (run: () => unknown) =>
	Promise.resolve()
		.then(run)
		.then(
			(value) => ({ returned: value }),
			(err: unknown) => err
		);

const drafts = () => db.select().from(lessonDraftsTable);

describe('/teach/lesson/[id] load', () => {
	it('opens for its teacher: the bar, the plan, its tasks, outline, resources and scenario', async () => {
		const data = await loadAs(TEACHER.cid);

		expect(data.draft).toEqual({
			id: draftId,
			revision: 0,
			content: { outline: {}, grades: NONE },
			startedAt: '2026-11-20T15:00:00.000Z',
			location: 'sweatbox'
		});
		expect(data.student).toEqual({
			cid: STUDENT.cid,
			key: 'TRK-1',
			name: 'Jo Rivera',
			course: 'S-GC'
		});
		expect(data.plan).toEqual({
			code: 'X-GC-2',
			title: 'Made-up lesson X-GC-2',
			time: 60,
			minimum: '2'
		});
		expect(data.changes).toEqual([]);
		expect(data.scale.map((p) => p.label)).toEqual(['Not yet', 'Nearly', 'Steady', 'Sharp']);
		expect(data.minimumPosition).toBe(2);
		expect(data.areas).toMatchObject([
			{ number: '1', name: 'Made-up clearances', rows: [{ number: '1.1' }, { number: '1.2' }] }
		]);
		expect(data.outline).toMatchObject([{ id: 'plan-x-gc-2-o1', label: 'Brief' }]);
		expect(data.resources).toEqual([
			{
				id: 'plan-x-gc-2-r1',
				title: 'Made-up chart',
				url: 'https://charts.example.com/xxx',
				note: ''
			},
			{
				id: 'plan-x-gc-2-r2',
				title: 'Made-up answer key',
				url: 'https://charts.example.com/xxx-answers',
				note: 'Keep this one to yourself.'
			}
		]);
		expect(data.scenario).toEqual({
			name: 'A quiet morning',
			difficulty: 'easy',
			studentPosition: 'XXX_GND',
			teacherPosition: 'XXX_TWR',
			atctrainer: '',
			events: [expect.objectContaining({ id: 'plan-x-gc-2-s1-e1' })]
		});
	});

	it('gives another teacher a 404, even one with their own draft for the student', async () => {
		await seedStudent(db, {
			member: null,
			request: null,
			teacher: { cid: OTHER, initials: 'OT' },
			teacherMember: { firstName: 'Kim', lastName: 'Cover' }
		});
		await start(OTHER);

		expect(await thrown(() => loadAs(OTHER))).toMatchObject({ status: 404 });
		expect(await thrown(() => loadAs(STUDENT.cid))).toMatchObject({ status: 404 });
	});

	it('gives a 404 for a draft that does not exist', async () => {
		expect(await thrown(() => loadAs(TEACHER.cid, 'no-such-draft'))).toMatchObject({
			status: 404,
			body: { message: 'Not found' }
		});
	});

	it('gives its teacher a 404 once they are removed from the teacher roster', async () => {
		await db
			.update(teachersTable)
			.set({ removedAt: new Date('2026-11-21T00:00:00Z') })
			.where(eq(teachersTable.cid, TEACHER.cid));

		expect(await thrown(() => loadAs(TEACHER.cid))).toMatchObject({ status: 404 });
		expect(await thrown(() => saveAs(TEACHER.cid, 0, {}))).toMatchObject({ status: 404 });
	});

	it('stays open for a teacher taken off the student, and a student at Needs CATP', async () => {
		await db
			.delete(teacherQualificationsTable)
			.where(eq(teacherQualificationsTable.cid, TEACHER.cid));
		await db
			.update(enrollmentsTable)
			.set({ status: 'needs-catp', teacher: null, gradesheetsEndedOn: '2026-11-21' })
			.where(eq(enrollmentsTable.id, 'req-1'));

		expect((await loadAs(TEACHER.cid)).plan.code).toBe('X-GC-2');
	});

	it('follows an edit to the edition, says what changed, and keeps a retired scenario chosen', async () => {
		const edited = fakeEdition({ version: { updatedAt: '2026-11-20T16:00:00.000Z' } });
		const plan = edited.modules[0].lessonPlans[1];
		plan.time = 90;
		plan.outline = [];
		plan.scenarios[0] = { ...plan.scenarios[0], retired: true };
		cms.editions[0] = edited;

		const data = await loadAs(TEACHER.cid);

		expect(data.plan.time).toBe(90);
		expect(data.outline).toEqual([]);
		expect(data.scenario?.name).toBe('A quiet morning');
		expect(data.changes).toEqual([
			'Its planned time is now 1:30 (was 1:00).',
			'The outline changed.',
			'The scenario A quiet morning was retired. It stays chosen.'
		]);
	});

	it('shows the plan as it was at Start when the edition has lost it', async () => {
		const edited = fakeEdition();
		edited.modules[0].lessonPlans.splice(1, 1);
		cms.editions[0] = edited;

		const data = await loadAs(TEACHER.cid);

		expect(data.plan.code).toBe('X-GC-2');
		expect(data.scenario?.name).toBe('A quiet morning');
		expect(data.changes).toEqual([
			'This lesson plan is no longer in the course edition. It is shown as it was when the lesson started.'
		]);
	});

	it('shows the plan as it was at Start while the CMS is down with no copy, without task area names', async () => {
		cms.fail('down');

		const data = await loadAs(TEACHER.cid);

		expect(data.plan.code).toBe('X-GC-2');
		expect(data.changes).toEqual([]);
		expect(data.areas[0].name).toBeNull();
		expect(data.scenario?.studentPosition).toBeNull();
	});

	it('answers 503 with the line when there is neither an edition nor the plan kept at Start', async () => {
		await db
			.update(lessonDraftsTable)
			.set({ planAsStarted: null })
			.where(eq(lessonDraftsTable.id, draftId));
		cms.fail('down');

		expect(await thrown(() => loadAs(TEACHER.cid))).toMatchObject({
			status: 503,
			body: { message: "This lesson can't be opened right now: the course can't be read." }
		});
	});
});

describe('/teach/lesson/[id] save', () => {
	it('saves the outline ticks and moves the revision on', async () => {
		expect(await saveAs(TEACHER.cid, 0, { 'plan-x-gc-2-o1': true, other: false })).toEqual({
			revision: 1
		});
		expect(await saveAs(TEACHER.cid, 1, { 'plan-x-gc-2-o1a': true })).toEqual({ revision: 2 });

		const data = await loadAs(TEACHER.cid);
		expect(data.draft.revision).toBe(2);
		expect(data.draft.content).toEqual({ outline: { 'plan-x-gc-2-o1a': true }, grades: NONE });
	});

	it('refuses a save from an older revision, as another tab’s, and keeps the newer one', async () => {
		await saveAs(TEACHER.cid, 0, { a: true });

		const refused = await saveAs(TEACHER.cid, 0, { b: true });

		expect(refused).toMatchObject({ status: 409, data: { error: STALE } });
		const [draft] = await drafts();
		expect(draft.content).toEqual({ outline: { a: true }, grades: NONE });
		expect(draft.revision).toBe(1);
	});

	it('gives another teacher a 404 and saves nothing', async () => {
		await seedStudent(db, {
			member: null,
			request: null,
			teacher: { cid: OTHER, initials: 'OT' },
			teacherMember: { firstName: 'Kim', lastName: 'Cover' }
		});

		expect(await thrown(() => saveAs(OTHER, 0, { a: true }))).toMatchObject({ status: 404 });
		const [draft] = await drafts();
		expect(draft.revision).toBe(0);
	});

	it('refuses a save it cannot read', async () => {
		const result = await actions.save(
			event(TEACHER.cid, draftId, {
				revision: '0',
				content: '{"outline":{"a":"yes"}}'
			}) as unknown as Parameters<typeof actions.save>[0]
		);

		expect(result).toMatchObject({ status: 400, data: { error: 'This save could not be read.' } });
	});
});

describe('/teach/lesson/[id] grading', () => {
	it('says which tasks are graded, and that this is a first lesson until gradesheets are filed', async () => {
		const data = await loadAs(TEACHER.cid);

		expect(data.tasks).toEqual([
			{
				id: T1,
				rowId: `task-${T1}`,
				name: 'Issue a made-up clearance',
				required: true,
				statements: {
					knowledge: 'Knows the parts of a made-up clearance.',
					skill: 'Issues one without prompting.'
				}
			},
			{
				id: 'plan-x-gc-2-t2',
				rowId: 'task-plan-x-gc-2-t2',
				name: 'Amend a made-up clearance',
				required: false,
				statements: { knowledge: '', skill: '' }
			}
		]);
		expect(data.tasks.map(isGraded)).toEqual([true, false]);
		expect(data.earlier).toEqual({ repeat: false, metBefore: [] });
	});

	it('is a repeat once a lesson on its plan is filed, with the tasks that lesson met', async () => {
		// A lesson on another plan says nothing to this one.
		const [line] = shownLines((await seedGradesheet(db)).lines);
		expect((await loadAs(TEACHER.cid)).earlier).toEqual({ repeat: false, metBefore: [] });

		// X-GC-2's minimum is the second point: a first lesson below it, then one that met it.
		const on = { lessonPlanId: 'plan-x-gc-2' };
		const mark = (position: number) => ({ position, number: position, label: `Point ${position}` });
		await seedGradesheet(db, {
			...on,
			id: 'sheet-2',
			lines: [{ ...line, taskId: T1, mark: mark(1) }]
		});
		expect((await loadAs(TEACHER.cid)).earlier).toEqual({ repeat: true, metBefore: [] });

		await seedGradesheet(db, {
			...on,
			id: 'sheet-3',
			startedAt: new Date('2026-11-12T15:00:00Z'),
			lines: [{ ...line, taskId: T1, mark: mark(2) }]
		});
		expect((await loadAs(TEACHER.cid)).earlier).toEqual({ repeat: true, metBefore: [T1] });
	});

	it('saves the grades with the draft, and opens with them', async () => {
		expect(await saveAs(TEACHER.cid, 0, {}, undefined, LOW)).toEqual({ revision: 1 });

		const data = await loadAs(TEACHER.cid);
		expect(data.draft).toMatchObject({ revision: 1, content: { outline: {}, grades: LOW } });
		const [draft] = await drafts();
		expect(draft.content.grades).toEqual(LOW);
	});

	it('refuses grades from an older revision and keeps the newer ones', async () => {
		await saveAs(TEACHER.cid, 0, {}, undefined, LOW);

		const refused = await saveAs(TEACHER.cid, 0, {}, undefined, {
			marks: { [T1]: 'not-observed' }
		});

		expect(refused).toMatchObject({ status: 409, data: { error: STALE } });
		const [draft] = await drafts();
		expect(draft.content.grades).toEqual(LOW);
	});

	it('refuses a grade it cannot read', async () => {
		const result = await saveAs(TEACHER.cid, 0, {}, undefined, {
			reasons: { [T1]: 'bad luck' }
		});

		expect(result).toMatchObject({ status: 400, data: { error: 'This save could not be read.' } });
	});

	it('opens a draft saved before grading with no grades', async () => {
		await db
			.update(lessonDraftsTable)
			.set({ content: { outline: { a: true } } as never })
			.where(eq(lessonDraftsTable.id, draftId));

		expect((await loadAs(TEACHER.cid)).draft.content).toEqual({
			outline: { a: true },
			grades: NONE
		});
	});

	it('takes a removed task’s mark with it, names the task, and keeps the other grades', async () => {
		const t2 = 'plan-x-gc-2-t2';
		await saveAs(TEACHER.cid, 0, {}, undefined, {
			marks: { ...LOW.marks, [t2]: 'not-observed' },
			reasons: LOW.reasons,
			comments: { ...LOW.comments, [t2]: 'Ran out of time.' }
		});
		const edited = fakeEdition({ version: { updatedAt: '2026-11-20T16:00:00.000Z' } });
		edited.modules[0].lessonPlans[1].tasks.shift();
		cms.editions[0] = edited;

		const data = await loadAs(TEACHER.cid);

		expect(data.changes).toEqual(['Tasks taken out: 1.1 Issue a made-up clearance.']);
		expect(data.tasks.map((t) => t.id)).toEqual([t2]);
		expect(data.draft.content).toEqual({
			outline: {},
			grades: {
				marks: { [t2]: 'not-observed' },
				reasons: {},
				comments: { [t2]: 'Ran out of time.' }
			}
		});
	});

	it('gives an added task no grade and applies a changed minimum at once', async () => {
		await saveAs(TEACHER.cid, 0, {}, undefined, LOW);
		const edited = fakeEdition({ version: { updatedAt: '2026-11-20T16:00:00.000Z' } });
		const plan = edited.modules[0].lessonPlans[1];
		plan.minimum = edited.scale!.points[3];
		plan.tasks.push({ ...plan.tasks[0], id: 'plan-x-gc-2-t3' });
		cms.editions[0] = edited;

		const data = await loadAs(TEACHER.cid);

		expect(data.minimumPosition).toBe(4);
		expect(data.tasks.map((t) => t.id)).toEqual([T1, 'plan-x-gc-2-t2', 'plan-x-gc-2-t3']);
		expect(data.draft.content).toEqual({ outline: {}, grades: LOW });
	});

	it('can still be graded on the plan as it was at Start once the edition has lost it', async () => {
		const edited = fakeEdition();
		edited.modules[0].lessonPlans.splice(1, 1);
		cms.editions[0] = edited;

		expect((await loadAs(TEACHER.cid)).tasks.map((t) => t.id)).toEqual([T1, 'plan-x-gc-2-t2']);
		expect(await saveAs(TEACHER.cid, 0, {}, undefined, LOW)).toEqual({ revision: 1 });
		expect((await loadAs(TEACHER.cid)).draft.content).toEqual({ outline: {}, grades: LOW });
	});

	describe('a task added after Start', () => {
		const T3 = 'plan-x-gc-2-t3';
		const ADDED_AT = '2026-11-20T16:00:00.000Z';
		const withT3 = () => {
			const edited = fakeEdition({ version: { updatedAt: ADDED_AT } });
			const plan = edited.modules[0].lessonPlans[1];
			plan.tasks.push({
				...plan.tasks[0],
				id: T3,
				task: { id: 'task-1-3', number: '1.3', name: 'Cancel a made-up clearance' }
			});
			return edited;
		};
		/** The CMS is asked again at the next read, not answered from its copy. */
		const expireCopies = () =>
			db.update(cmsCopiesTable).set({ fetchedAt: new Date('2026-01-01T00:00:00Z') });
		/** Opened with the task added and graded, which is what the last-seen copy is taken from. */
		async function gradedWithT3() {
			cms.editions[0] = withT3();
			expect((await loadAs(TEACHER.cid)).tasks.map((t) => t.id)).toContain(T3);
			expect(
				await saveAs(TEACHER.cid, 0, {}, undefined, {
					...NONE,
					marks: { [T3]: 'not-observed' },
					comments: { [T3]: 'Went well.' }
				})
			).toEqual({ revision: 1 });
		}
		const grades = (data: Loaded) => (data.draft.content as { grades: typeof NONE }).grades;

		it('can still be graded and filed on its last copy once the plan leaves the edition', async () => {
			await gradedWithT3();
			await expireCopies();
			const edited = fakeEdition({ version: { updatedAt: '2026-11-20T17:00:00.000Z' } });
			edited.modules[0].lessonPlans.splice(1, 1);
			cms.editions[0] = edited;

			const data = await loadAs(TEACHER.cid);

			expect(data.tasks.map((t) => t.id)).toEqual([T1, 'plan-x-gc-2-t2', T3]);
			expect(grades(data).marks).toEqual({ [T3]: 'not-observed' });
			expect(grades(data).comments).toEqual({ [T3]: 'Went well.' });
		});

		it('is named in the notice, with its mark taken with it, once it is taken out again', async () => {
			await gradedWithT3();
			await expireCopies();
			cms.editions[0] = fakeEdition({ version: { updatedAt: '2026-11-20T17:00:00.000Z' } });

			const data = await loadAs(TEACHER.cid);

			expect(data.changes).toEqual(['Tasks taken out: 1.3 Cancel a made-up clearance.']);
			expect(grades(data)).toEqual(NONE);
		});
	});

	it('keeps every grade while the edition can’t be read', async () => {
		await saveAs(TEACHER.cid, 0, {}, undefined, {
			...LOW,
			marks: { ...LOW.marks, 'added-since-start': 'not-observed' }
		});
		cms.fail('down');

		const data = await loadAs(TEACHER.cid);
		expect(Object.keys((data.draft.content as { grades: typeof LOW }).grades.marks)).toEqual([
			T1,
			'added-since-start'
		]);
	});
});

describe('/teach/lesson/[id] discard', () => {
	it('deletes the draft, keeps nothing, and goes back to /teach', async () => {
		await saveAs(TEACHER.cid, 0, { a: true });

		expect(await thrown(() => discardAs(TEACHER.cid))).toMatchObject({
			status: 303,
			location: '/teach'
		});
		expect(await drafts()).toEqual([]);
		expect(await thrown(() => loadAs(TEACHER.cid))).toMatchObject({ status: 404 });
	});

	it('gives another teacher a 404 and deletes nothing', async () => {
		expect(await thrown(() => discardAs(STUDENT.cid))).toMatchObject({ status: 404 });
		expect(await drafts()).toHaveLength(1);
	});
});
