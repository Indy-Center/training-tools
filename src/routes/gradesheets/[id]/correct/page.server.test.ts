import { beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import type { Database } from '$lib/server/db';
import { testDb } from '$lib/server/test-db';
import { enrollmentsTable } from '$lib/db/schema/enrollments';
import { gradesheetsTable, type InsertGradesheet } from '$lib/db/schema/gradesheets';
import { teacherQualificationsTable } from '$lib/db/schema/teachers';
import { CORRECTION_CLOSED, CORRECTION_LATER_FILED } from '$lib/server/lessons/corrections';
import { noLongerMet, type LessonNames } from '$lib/no-longer-met';
import type { FiledLesson } from '$lib/passing';
import { CMS_ENV, fakeCms, fakeEdition, fakeLessonPlan } from '$lib/testing/cms';
import { answerOf, formEvent, loadEvent } from '$lib/testing/event';
import { routeFetch } from '$lib/testing/fetch';
import { testSession } from '$lib/testing/identity';
import { fakeLarry } from '$lib/testing/larry';
import { describeNamedActions } from '$lib/testing/named-actions';
import { requestOnFile, seedGradesheet, seedStudent, STUDENT, TEACHER } from '$lib/testing/seed';
import { fakeVatusaRecords } from '$lib/testing/vatusa';
import { actions, load } from './+page.server';

/**
 * `/gradesheets/[id]/correct` as each who, on the in-memory D1, with the CMS,
 * VATUSA and larry faked. Every person and lesson is made up.
 */

describeNamedActions('/gradesheets/[id]/correct', actions, ['save']);

const ADMIN = '1000900';
const OTHER = '1000002';
const NOW = new Date('2026-11-12T12:00:00Z');
const RECORD = 70_001;
const STALE = 'This gradesheet was changed since you opened it. Reload to see it.';
const point = (position: number) => ({
	position,
	number: position,
	label: ['Not yet', 'Nearly', 'Steady', 'Sharp'][position - 1]
});
const scale = [1, 2, 3, 4].map((p) => ({ ...point(p), description: '' }));
const line = (n: number, mark: number | 'not-observed') => ({
	taskId: `t${n}`,
	number: `1.${n}`,
	name: `Made-up task ${n}`,
	required: true,
	mark: mark === 'not-observed' ? mark : point(mark),
	reason: null,
	comment: ''
});

let db: Database;
let vatusa: ReturnType<typeof fakeVatusaRecords>;
let larry: ReturnType<typeof fakeLarry>;
let env: Partial<Env>;

/** X-GC-1, first lesson of day 10: both tasks at the minimum, so passed. */
const sheetOne = (over: Partial<InsertGradesheet> = {}) =>
	seedGradesheet(db, {
		scale,
		lines: [line(1, 3), line(2, 3)],
		result: 'passed',
		...over
	});

const FIELDS = {
	revision: '0',
	start: '2026-11-10T15:00:00.000Z',
	duration: '1:00',
	position: 'ZID_GND',
	generalComments: '',
	'mark-t1': '3',
	'mark-t2': '3'
};

const parts = (cid: string, roles: string[], id: string) => ({
	db,
	session: testSession({ cid }, roles),
	env,
	params: { id },
	url: `https://training.example.com/gradesheets/${id}/correct`
});

const save = (
	cid: string,
	form: Record<string, string> = FIELDS,
	roles: string[] = [],
	id = 'sheet-1'
) => answerOf(() => actions.save(formEvent(form, parts(cid, roles, id))));
const open = (cid: string, roles: string[] = [], id = 'sheet-1') =>
	answerOf(() => load(loadEvent(parts(cid, roles, id))));

const stored = async (id = 'sheet-1') =>
	(await db.query.gradesheetsTable.findFirst({ where: eq(gradesheetsTable.id, id) }))!;
const request = () => requestOnFile(db);

beforeEach(async () => {
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(NOW);
	db = testDb();
	larry = fakeLarry();
	vatusa = fakeVatusaRecords(
		{ [STUDENT.cid]: [{ id: RECORD, location: 2, score: 2, notes: 'old', position: 'ZID_GND' }] },
		{ nextId: 80_000 }
	);
	vi.stubGlobal('fetch', routeFetch(fakeCms(), vatusa));
	// No VATUSA key unless a test sets one: nothing is sent.
	env = { ...CMS_ENV, LARRY: larry.binding } as unknown as Partial<Env>;
	await seedStudent(db, {
		request: { status: 'in-training', lessonPasses: { 'plan-x-gc-1': 'sheet-1' } }
	});
});

const LIVE = { VATUSA_API_KEY: 'made-up-key', CTRS_SUBMIT: 'live' };
const live = () => {
	env = { ...env, ...LIVE } as Partial<Env>;
};

describe('/gradesheets/[id]/correct load', () => {
	it('opens for its teacher and an admin with the gradesheet’s own tasks, scale and minimum', async () => {
		await sheetOne({ minimum: { ...point(3), description: '' } });
		for (const [cid, roles] of [
			[TEACHER.cid, []],
			[ADMIN, ['training:admin']]
		] as const) {
			const data = (await open(cid, [...roles])) as {
				sheet: {
					id: string;
					revision: number;
					duration: string;
					scale: unknown[];
					lines: unknown[];
				};
				student: { name: string };
				positions: string[];
			};
			expect(data.sheet).toMatchObject({ id: 'sheet-1', revision: 0, duration: '1:00' });
			expect(data.sheet.scale).toHaveLength(4);
			expect(data.sheet.lines).toHaveLength(2);
			expect(data.student.name).toBe('Jo Rivera');
			expect(data.positions).toContain('ZID_GND');
		}
	});

	it('is a 404 for the student, another teacher and staff who are not admins', async () => {
		await sheetOne();
		for (const [cid, roles] of [
			[STUDENT.cid, []],
			[OTHER, []],
			['1000800', ['training:students:manage']]
		] as const) {
			expect(await open(cid, [...roles])).toMatchObject({ status: 404 });
		}
		expect(await open(ADMIN, ['training:admin'], 'no-such-sheet')).toMatchObject({ status: 404 });
	});

	it('is a 404 for its teacher once their qualification has ended, to an admin still open', async () => {
		await sheetOne();
		await db
			.update(teacherQualificationsTable)
			.set({ endedAt: new Date('2026-11-12T12:00:00Z') })
			.where(eq(teacherQualificationsTable.cid, TEACHER.cid));
		expect(await open(TEACHER.cid)).toMatchObject({ status: 404 });
		expect(await open(ADMIN, ['training:admin'])).toMatchObject({ sheet: { id: 'sheet-1' } });
	});

	it('lets its teacher in when the later gradesheet is voided, and not while it stands', async () => {
		await sheetOne();
		await sheetOne({
			id: 'sheet-2',
			lessonPlanId: 'plan-x-gc-2',
			filedAt: new Date('2026-11-11T15:00:00Z')
		});
		expect(await open(TEACHER.cid)).toMatchObject({ status: 303 });

		await db
			.update(gradesheetsTable)
			.set({ voidedAt: NOW, voidedByCid: ADMIN, voidReason: 'A made-up reason.' })
			.where(eq(gradesheetsTable.id, 'sheet-2'));
		expect(await open(TEACHER.cid)).toHaveProperty('sheet');
		expect(await save(TEACHER.cid, { ...FIELDS, 'comment-t1': 'Fine.' })).toMatchObject({
			status: 303,
			location: '/gradesheets/sheet-1?corrected'
		});
	});

	it('sends its teacher back to the gradesheet once a later one is filed, but not an admin', async () => {
		await sheetOne();
		await sheetOne({
			id: 'sheet-2',
			lessonPlanId: 'plan-x-gc-2',
			filedAt: new Date('2026-11-11T15:00:00Z')
		});
		expect(await open(TEACHER.cid)).toMatchObject({
			status: 303,
			location: '/gradesheets/sheet-1'
		});
		expect(await open(ADMIN, ['training:admin'])).toHaveProperty('sheet');
	});
});

describe('/gradesheets/[id]/correct save', () => {
	it('saves any field but the student and plan, recalculating nothing it need not, and goes to the gradesheet', async () => {
		await sheetOne();

		const result = await save(TEACHER.cid, {
			...FIELDS,
			start: '2026-11-10T16:30:00.000Z',
			duration: '0:45',
			position: 'ZID_TWR',
			generalComments: ' Changed. ',
			'comment-t1': 'Fine.'
		});

		expect(result).toMatchObject({ status: 303, location: '/gradesheets/sheet-1?corrected' });
		expect(await stored()).toMatchObject({
			revision: 1,
			correctedByCid: TEACHER.cid,
			correctedAt: NOW,
			startedAt: new Date('2026-11-10T16:30:00Z'),
			durationMinutes: 45,
			position: 'ZID_TWR',
			generalComments: 'Changed.',
			result: 'passed',
			cid: STUDENT.cid,
			lessonPlanId: 'plan-x-gc-1',
			nextLessonPlanId: 'plan-x-gc-2'
		});
		expect((await stored()).lines[0]).toMatchObject({ taskId: 't1', comment: 'Fine.' });
		expect((await request()).lessonPasses).toEqual({ 'plan-x-gc-1': 'sheet-1' });
	});

	it('corrects a gradesheet of a course the request has left alone: no pass, revision or other lesson changes', async () => {
		await sheetOne();
		await sheetOne({
			id: 'sheet-2',
			startedAt: new Date('2026-11-11T15:00:00Z'),
			filedAt: new Date('2026-11-11T15:00:00Z'),
			result: 'neutral'
		});
		// Changed to another course: the passes were cleared, and the gradesheets stay as records.
		await db
			.update(enrollmentsTable)
			.set({ course: 'S-LC', lessonPasses: { 'plan-new': 'sheet-new' }, revision: 4 });

		const result = await save(
			ADMIN,
			{ ...FIELDS, 'mark-t1': '1', 'reason-t1': 'skill', 'comment-t1': 'Missed.' },
			['training:admin']
		);

		expect(result).toMatchObject({ status: 303, location: '/gradesheets/sheet-1?corrected' });
		expect(await stored()).toMatchObject({ revision: 1, result: 'not-passed' });
		expect((await stored('sheet-2')).result).toBe('neutral');
		expect(await request()).toMatchObject({
			lessonPasses: { 'plan-new': 'sheet-new' },
			revision: 4
		});
	});

	it('loses a pass that only this gradesheet earned, and leaves next and the card alone', async () => {
		await sheetOne({ endsCourse: 'rating-exam' });
		await db.update(enrollmentsTable).set({ nextLessonPlanId: 'plan-x-gc-2' });

		const result = await save(
			ADMIN,
			{
				...FIELDS,
				'mark-t2': '1',
				'reason-t2': 'skill',
				'comment-t2': 'Missed the made-up readback.'
			},
			['training:admin']
		);

		expect(result).toMatchObject({
			status: 303,
			location: '/gradesheets/sheet-1?corrected&cardStopped'
		});
		expect(await stored()).toMatchObject({
			result: 'not-passed',
			endsCourse: 'rating-exam',
			cardMovedAt: null,
			cardTestAt: null,
			cardStoppedAt: NOW
		});
		const after = await request();
		expect(after.lessonPasses).toEqual({});
		expect(after.nextLessonPlanId).toBe('plan-x-gc-2');
	});

	it('stops the card move waiting on a pass the 0054 rule turns into incomplete', async () => {
		await sheetOne({ endsCourse: 'rating-exam' });

		const result = await save(TEACHER.cid, { ...FIELDS, 'mark-t2': 'no' });

		expect(result).toMatchObject({
			status: 303,
			location: '/gradesheets/sheet-1?corrected&cardStopped'
		});
		expect(await stored()).toMatchObject({ result: 'incomplete', cardStoppedAt: NOW });
		expect((await request()).lessonPasses).toEqual({});
		const { owesCardMove } = await import('$lib/server/lessons/card-moves');
		expect(owesCardMove(await stored())).toBe(false);
	});

	it('says nothing of the card when the pass is lost but no move is owed', async () => {
		await sheetOne();

		const result = await save(TEACHER.cid, { ...FIELDS, 'mark-t2': 'no' });

		expect(result).toMatchObject({ status: 303, location: '/gradesheets/sheet-1?corrected' });
		expect((await stored()).cardStoppedAt).toBeNull();
	});

	it('leaves a move owed when the pass is kept', async () => {
		await sheetOne({ endsCourse: 'rating-exam' });

		const result = await save(TEACHER.cid, { ...FIELDS, 'comment-t1': 'Fine.' });

		expect(result).toMatchObject({ status: 303, location: '/gradesheets/sheet-1?corrected' });
		expect((await stored()).cardStoppedAt).toBeNull();
	});

	it('keeps the pass when another gradesheet still passes the plan', async () => {
		await sheetOne({ endsCourse: 'rating-exam' });
		await sheetOne({
			id: 'sheet-2',
			result: 'neutral',
			startedAt: new Date('2026-11-11T15:00:00Z'),
			filedAt: new Date('2026-11-11T15:00:00Z')
		});
		await db.update(enrollmentsTable).set({ nextLessonPlanId: 'plan-x-gc-2' });

		const result = await save(
			ADMIN,
			{ ...FIELDS, 'mark-t2': '1', 'reason-t2': 'skill', 'comment-t2': 'Missed.' },
			['training:admin']
		);

		expect(result).toMatchObject({ status: 303 });
		expect((await stored()).result).toBe('not-passed');
		expect((await stored('sheet-2')).result).toBe('passed');
		const after = await request();
		expect(after.lessonPasses).toEqual({ 'plan-x-gc-1': 'sheet-2' });
		expect(after.nextLessonPlanId).toBe('plan-x-gc-2');
	});

	it('gains a pass, and moves a later repeat’s result with it', async () => {
		await sheetOne({ result: 'not-passed', lines: [line(1, 3), line(2, 1)] });
		await sheetOne({
			id: 'sheet-2',
			result: 'not-passed',
			startedAt: new Date('2026-11-11T15:00:00Z'),
			filedAt: new Date('2026-11-11T15:00:00Z'),
			lines: [line(1, 3), line(2, 2)]
		});
		await db.update(enrollmentsTable).set({ lessonPasses: {} });

		const result = await save(ADMIN, { ...FIELDS, 'mark-t2': '4' }, ['training:admin']);

		expect(result).toMatchObject({ status: 303 });
		expect((await stored()).result).toBe('passed');
		expect((await stored('sheet-2')).result).toBe('neutral');
		expect((await request()).lessonPasses).toEqual({ 'plan-x-gc-1': 'sheet-1' });
	});

	it('turns not passed into passed when the only grade below the minimum is raised', async () => {
		// An optional task below the minimum is all that failed the lesson.
		await sheetOne({
			result: 'not-passed',
			lines: [
				line(1, 3),
				{ ...line(2, 2), required: false, reason: 'skill', comment: 'A made-up slip.' }
			]
		});
		await db.update(enrollmentsTable).set({ lessonPasses: {} });

		const result = await save(TEACHER.cid);

		expect(result).toMatchObject({ status: 303 });
		expect((await stored()).result).toBe('passed');
		expect((await request()).lessonPasses).toEqual({ 'plan-x-gc-1': 'sheet-1' });
	});

	it('turns passed into incomplete when a required task becomes not observed, losing the pass', async () => {
		await sheetOne();

		const result = await save(TEACHER.cid, { ...FIELDS, 'mark-t2': 'no' });

		expect(result).toMatchObject({ status: 303 });
		expect((await stored()).result).toBe('incomplete');
		expect((await request()).lessonPasses).toEqual({});
	});

	it('moves between not passed and incomplete', async () => {
		await sheetOne({
			result: 'not-passed',
			lines: [line(1, 3), { ...line(2, 1), reason: 'skill', comment: 'A made-up slip.' }]
		});
		await db.update(enrollmentsTable).set({ lessonPasses: {} });

		await save(TEACHER.cid, { ...FIELDS, 'mark-t2': 'no' });
		expect((await stored()).result).toBe('incomplete');

		await save(TEACHER.cid, {
			...FIELDS,
			revision: '1',
			'mark-t2': '1',
			'reason-t2': 'skill',
			'comment-t2': 'A made-up slip.'
		});
		expect((await stored()).result).toBe('not-passed');
		expect((await request()).lessonPasses).toEqual({});
	});

	describe('with a repeat that left a required task to this lesson', () => {
		/** The repeat: task 1 graded again, task 2 its hidden line, met by sheet-1. */
		const repeat = (over: Partial<InsertGradesheet> = {}) =>
			sheetOne({
				id: 'sheet-2',
				startedAt: new Date('2026-11-11T15:00:00Z'),
				filedAt: new Date('2026-11-11T15:00:00Z'),
				lines: [
					line(1, 3),
					{
						taskId: 't2',
						number: '1.2',
						name: 'Made-up task 2',
						required: true,
						mark: null,
						metBy: 'sheet-1'
					}
				],
				...over
			});

		it('turns the repeat incomplete when the task is no longer met, and the pass is lost', async () => {
			await sheetOne();
			await repeat();

			const result = await save(
				ADMIN,
				{ ...FIELDS, 'mark-t2': '1', 'reason-t2': 'skill', 'comment-t2': 'Missed.' },
				['training:admin']
			);

			expect(result).toMatchObject({ status: 303 });
			expect((await stored()).result).toBe('not-passed');
			expect((await stored('sheet-2')).result).toBe('incomplete');
			expect((await request()).lessonPasses).toEqual({});
		});

		describe('once the repeat has earned the pass', () => {
			// The first lesson met task 2 and not task 1; the repeat left task 2 to it and passed.
			beforeEach(async () => {
				await sheetOne({
					result: 'not-passed',
					lines: [{ ...line(1, 1), reason: 'skill', comment: 'Missed.' }, line(2, 3)]
				});
				await repeat({ vatusaRecordId: 70_002 });
				await db.update(enrollmentsTable).set({ lessonPasses: { 'plan-x-gc-1': 'sheet-2' } });
			});
			const FIRST = { ...FIELDS, 'mark-t1': '1', 'reason-t1': 'skill', 'comment-t1': 'Missed.' };

			it('keeps the pass when the first lesson is corrected to no longer meet the task: the repeat turns incomplete and its VATUSA record is behind', async () => {
				live();
				const result = await save(
					ADMIN,
					{ ...FIRST, 'mark-t2': '1', 'reason-t2': 'skill', 'comment-t2': 'Missed.' },
					['training:admin']
				);

				expect(result).toMatchObject({ status: 303, location: '/gradesheets/sheet-1?corrected' });
				expect(await stored('sheet-2')).toMatchObject({
					result: 'incomplete',
					revision: 0,
					vatusaUpdateSince: NOW
				});
				expect((await request()).lessonPasses).toEqual({ 'plan-x-gc-1': 'sheet-2' });
			});

			it('keeps a pass the rules alone would no longer give through a correction of a comment', async () => {
				// As a filing with an earlier start left it: the task the repeat stood on, graded lower since.
				await sheetOne({
					id: 'sheet-3',
					result: 'not-passed',
					startedAt: new Date('2026-11-10T20:00:00Z'),
					filedAt: new Date('2026-11-12T09:00:00Z'),
					lines: [line(1, 3), { ...line(2, 1), reason: 'skill', comment: 'Missed.' }]
				});
				await db
					.update(gradesheetsTable)
					.set({ result: 'incomplete' })
					.where(eq(gradesheetsTable.id, 'sheet-2'));

				const result = await save(
					ADMIN,
					{
						...FIELDS,
						start: '2026-11-10T20:00:00.000Z',
						'mark-t2': '1',
						'reason-t2': 'skill',
						'comment-t2': 'Missed the made-up readback.',
						generalComments: 'Reworded.'
					},
					['training:admin'],
					'sheet-3'
				);

				expect(result).toMatchObject({ status: 303, location: '/gradesheets/sheet-3?corrected' });
				expect((await stored('sheet-3')).generalComments).toBe('Reworded.');
				expect((await stored('sheet-2')).result).toBe('incomplete');
				expect((await request()).lessonPasses).toEqual({ 'plan-x-gc-1': 'sheet-2' });
			});

			it('loses the pass when the repeat itself is corrected below the minimum', async () => {
				const fields: Record<string, string> = {
					...FIRST,
					start: '2026-11-11T15:00:00.000Z'
				};
				delete fields['mark-t2'];
				const result = await save(ADMIN, fields, ['training:admin'], 'sheet-2');

				expect(result).toMatchObject({ status: 303 });
				expect((await stored('sheet-2')).result).toBe('not-passed');
				expect((await request()).lessonPasses).toEqual({});
			});
		});

		it('passes the repeat again when the task is met again', async () => {
			await sheetOne({
				result: 'not-passed',
				lines: [line(1, 3), { ...line(2, 1), reason: 'skill', comment: 'Missed.' }]
			});
			await repeat({ result: 'incomplete' });
			await db.update(enrollmentsTable).set({ lessonPasses: {} });

			await save(ADMIN, FIELDS, ['training:admin']);

			expect((await stored()).result).toBe('passed');
			expect((await stored('sheet-2')).result).toBe('passed');
			expect((await request()).lessonPasses).toEqual({ 'plan-x-gc-1': 'sheet-1' });
		});

		describe('once its task is met nowhere', () => {
			const LOWER = { ...FIELDS, 'mark-t2': '1', 'reason-t2': 'skill', 'comment-t2': 'Missed.' };
			const notObserved = {
				taskId: 't2',
				number: '1.2',
				name: 'Made-up task 2',
				required: true,
				mark: 'not-observed',
				reason: null,
				comment: ''
			};

			it('makes the repeat’s hidden line a not observed one, in its place, and puts its VATUSA record behind', async () => {
				live();
				await sheetOne();
				await repeat({ vatusaRecordId: 70_002 });

				await save(ADMIN, LOWER, ['training:admin']);

				expect(await stored('sheet-2')).toMatchObject({
					result: 'incomplete',
					lines: [line(1, 3), notObserved],
					revision: 0,
					vatusaUpdateSince: NOW
				});
			});

			it('lists the task on the repeat’s Correct, and grading it at the minimum turns Incomplete into Passed', async () => {
				await sheetOne();
				await repeat();
				await save(ADMIN, LOWER, ['training:admin']);

				const data = (await open(ADMIN, ['training:admin'], 'sheet-2')) as {
					sheet: { lines: { taskId: string; mark: unknown }[]; result: string };
					grades: { marks: Record<string, unknown> };
				};
				expect(data.sheet.result).toBe('incomplete');
				expect(data.sheet.lines.map((l) => [l.taskId, l.mark])).toEqual([
					['t1', point(3)],
					['t2', 'not-observed']
				]);
				expect(data.grades.marks).toEqual({ t1: point(3), t2: 'not-observed' });

				const result = await save(
					ADMIN,
					{ ...FIELDS, start: '2026-11-11T15:00:00.000Z', revision: '0' },
					['training:admin'],
					'sheet-2'
				);

				expect(result).toMatchObject({ status: 303, location: '/gradesheets/sheet-2?corrected' });
				expect(await stored('sheet-2')).toMatchObject({
					result: 'passed',
					lines: [line(1, 3), line(2, 3)]
				});
				expect((await request()).lessonPasses).toEqual({ 'plan-x-gc-1': 'sheet-2' });
			});

			it('makes it one when the repeat itself is corrected to a start before the lesson that met it', async () => {
				await sheetOne();
				await repeat();
				const fields: Record<string, string> = { ...FIELDS, start: '2026-11-09T15:00:00.000Z' };
				delete fields['mark-t2'];

				await save(ADMIN, fields, ['training:admin'], 'sheet-2');

				expect(await stored('sheet-2')).toMatchObject({
					result: 'incomplete',
					lines: [line(1, 3), notObserved]
				});
			});

			it('sends the page what its warning needs: the request’s passes and the tasks that can be left unmet', async () => {
				await sheetOne();
				await repeat();
				const data = (await open(ADMIN, ['training:admin'])) as {
					filed: FiledLesson[];
					passes: Record<string, string>;
					names: Record<string, LessonNames>;
				};
				expect(data.passes).toEqual({ 'plan-x-gc-1': 'sheet-1' });
				expect(data.names['sheet-2']).toEqual({
					planCode: 'X-GC-1',
					tasks: { t2: '1.2 Made-up task 2' }
				});
				// What the page works out as the admin lowers task 2.
				const lowered = data.filed.find((l) => l.id === 'sheet-1')!;
				const corrected = {
					...lowered,
					lines: lowered.lines.map((l) => (l.taskId === 't2' ? { ...l, mark: point(1) } : l))
				};
				expect(noLongerMet(data.filed, { corrected }, data.passes, data.names)).toEqual([
					{
						id: 'sheet-2',
						planCode: 'X-GC-1',
						startedAt: new Date('2026-11-11T15:00:00Z'),
						task: '1.2 Made-up task 2'
					}
				]);
			});
		});

		it('keeps the hidden line when the repeat itself is corrected, and its result', async () => {
			await sheetOne();
			await repeat();

			const fields: Record<string, string> = {
				...FIELDS,
				start: '2026-11-11T15:00:00.000Z',
				generalComments: 'Changed.'
			};
			delete fields['mark-t2'];
			const result = await save(ADMIN, fields, ['training:admin'], 'sheet-2');

			expect(result).toMatchObject({ status: 303 });
			const after = await stored('sheet-2');
			expect(after.result).toBe('passed');
			expect(after.lines[1]).toMatchObject({ taskId: 't2', mark: null, metBy: 'sheet-1' });
			expect((await request()).lessonPasses).toEqual({ 'plan-x-gc-1': 'sheet-1' });
		});
	});

	it('leaves a repeat of a plan already passed neutral, whatever it is corrected to', async () => {
		await sheetOne();
		await sheetOne({
			id: 'sheet-2',
			result: 'neutral',
			startedAt: new Date('2026-11-11T15:00:00Z'),
			filedAt: new Date('2026-11-11T15:00:00Z'),
			lines: [line(1, 3), { ...line(2, 2), reason: 'skill', comment: 'Missed.' }]
		});
		const fields = { ...FIELDS, start: '2026-11-11T15:00:00.000Z' };

		// Still below the minimum, on another task.
		await save(
			ADMIN,
			{ ...fields, 'mark-t1': '1', 'reason-t1': 'skill', 'comment-t1': 'Missed.' },
			['training:admin'],
			'sheet-2'
		);
		expect((await stored('sheet-2')).result).toBe('neutral');
		expect((await stored()).result).toBe('passed');
		expect((await request()).lessonPasses).toEqual({ 'plan-x-gc-1': 'sheet-1' });
	});

	it('refuses what Finish refuses, with what is left to fix, and saves nothing', async () => {
		await sheetOne();

		const result = (await save(TEACHER.cid, {
			...FIELDS,
			duration: '',
			position: 'NOPE',
			'mark-t2': '1'
		})) as { status: number; toFix: { message: string }[]; problems: Record<string, string> };

		expect(result.status).toBe(400);
		expect(result.problems.duration).toBe('Write it as hours and minutes, such as 1:30.');
		expect(result.toFix.map((f) => f.message)).toEqual([
			'is below the minimum, so it needs a reason and a comment',
			'Write it as hours and minutes, such as 1:30.',
			'Pick the position the lesson was worked on.'
		]);
		expect((await stored()).revision).toBe(0);
	});

	describe('where it was taught', () => {
		/** X-GC-1 taught anywhere, on a scenario of one difficulty and one of two. */
		const SCENARIOS = fakeLessonPlan('X-GC-1').scenarios;
		const busy = {
			...SCENARIOS[0],
			id: 'plan-x-gc-1-s2',
			name: 'A busy evening',
			events: (['easy', 'hard'] as const).map((difficulty, n) => ({
				...SCENARIOS[0].events[0],
				id: `plan-x-gc-1-s2-e${n}`,
				difficulty
			}))
		};
		let cms: ReturnType<typeof fakeCms>;
		type Refused = { status: number; problems: Record<string, string> };

		beforeEach(() => {
			const base = fakeEdition();
			const plans = base.modules[0].lessonPlans;
			cms = fakeCms({
				editions: [
					fakeEdition({
						modules: [
							{
								...base.modules[0],
								lessonPlans: [
									fakeLessonPlan('X-GC-1', { scenarios: [SCENARIOS[0], busy] }),
									...plans.slice(1)
								]
							}
						]
					})
				]
			});
			vi.stubGlobal('fetch', routeFetch(cms, vatusa));
		});

		it('opens with the plan’s places, less the classroom for a lesson taught elsewhere, and its scenarios', async () => {
			await sheetOne({ location: 'sweatbox', scenarioName: 'A busy evening', difficulty: 'hard' });
			const data = (await open(TEACHER.cid)) as {
				sheet: { location: string; scenarioName: string; difficulty: string };
				places: {
					plan: { locations: string[]; scenarios: { id: string }[] };
					scenario: string;
					unreadable: boolean;
				};
			};
			expect(data.sheet).toMatchObject({
				location: 'sweatbox',
				scenarioName: 'A busy evening',
				difficulty: 'hard'
			});
			expect(data.places.plan.locations).toEqual(['live', 'sweatbox']);
			expect(data.places.plan.scenarios.map((s) => s.id)).toEqual([
				'plan-x-gc-1-s1',
				'plan-x-gc-1-s2'
			]);
			expect(data.places).toMatchObject({ scenario: 'plan-x-gc-1-s2', unreadable: false });
		});

		it('moves a classroom lesson to the live network', async () => {
			await sheetOne();
			expect(await save(TEACHER.cid, { ...FIELDS, location: 'live' })).toMatchObject({
				status: 303
			});
			expect(await stored()).toMatchObject({
				revision: 1,
				correctedByCid: TEACHER.cid,
				location: 'live',
				scenarioName: null,
				difficulty: null
			});
		});

		it('moves it to the sweatbox on a scenario, taking its one difficulty', async () => {
			await sheetOne();
			await save(TEACHER.cid, { ...FIELDS, location: 'sweatbox', scenario: 'plan-x-gc-1-s1' });
			expect(await stored()).toMatchObject({
				revision: 1,
				location: 'sweatbox',
				scenarioName: 'A quiet morning',
				difficulty: 'easy'
			});
		});

		it('changes the scenario and the difficulty of a sweatbox lesson', async () => {
			await sheetOne({ location: 'sweatbox', scenarioName: 'A quiet morning', difficulty: 'easy' });
			const sent = { ...FIELDS, location: 'sweatbox', scenario: 'plan-x-gc-1-s2' };
			await save(TEACHER.cid, { ...sent, difficulty: 'hard' });
			expect(await stored()).toMatchObject({
				revision: 1,
				scenarioName: 'A busy evening',
				difficulty: 'hard'
			});

			await save(TEACHER.cid, { ...sent, revision: '1', difficulty: 'easy' });
			expect(await stored()).toMatchObject({
				revision: 2,
				scenarioName: 'A busy evening',
				difficulty: 'easy'
			});
		});

		it('refuses a lesson taught elsewhere set back to the classroom, and saves nothing', async () => {
			await sheetOne({ location: 'live' });
			const result = (await save(TEACHER.cid, { ...FIELDS, location: 'classroom' })) as Refused;
			expect(result.status).toBe(400);
			expect(result.problems).toEqual({
				location: "It can't be set back to Classroom: VATUSA can't take that change."
			});
			expect(await stored()).toMatchObject({ revision: 0, location: 'live' });
		});

		it('asks what setup asks: where, a scenario in the sweatbox, a difficulty when it has several', async () => {
			await sheetOne();
			const problems = async (form: Record<string, string>) =>
				((await save(TEACHER.cid, { ...FIELDS, ...form })) as Refused).problems;
			expect(await problems({ location: 'nowhere' })).toEqual({ location: 'Choose where.' });
			expect(await problems({ location: 'sweatbox' })).toEqual({
				scenario: 'Choose a scenario.'
			});
			expect(await problems({ location: 'sweatbox', scenario: 'plan-x-gc-1-s2' })).toEqual({
				difficulty: 'Choose a difficulty.'
			});
			expect(await stored()).toMatchObject({ revision: 0, location: 'classroom' });
		});

		it('keeps a place and a scenario the plan no longer has, through a correction of something else', async () => {
			await sheetOne({ location: 'sweatbox', scenarioName: 'A retired one', difficulty: 'medium' });
			await save(TEACHER.cid, {
				...FIELDS,
				location: 'sweatbox',
				scenario: 'kept',
				generalComments: 'Changed.'
			});
			expect(await stored()).toMatchObject({
				revision: 1,
				generalComments: 'Changed.',
				location: 'sweatbox',
				scenarioName: 'A retired one',
				difficulty: 'medium'
			});
		});

		it('offers only what it has while the edition can’t be read, and still saves the rest', async () => {
			await sheetOne({ location: 'live' });
			cms.fail();
			const data = (await open(TEACHER.cid)) as {
				places: { plan: { locations: string[] }; unreadable: boolean };
			};
			expect(data.places).toMatchObject({ plan: { locations: ['live'] }, unreadable: true });

			const refused = (await save(TEACHER.cid, { ...FIELDS, location: 'sweatbox' })) as Refused;
			expect(refused.problems).toEqual({ location: 'Choose where.' });
			await save(TEACHER.cid, { ...FIELDS, location: 'live', generalComments: 'Changed.' });
			expect(await stored()).toMatchObject({ location: 'live', generalComments: 'Changed.' });
		});

		it('sends VATUSA the corrected place and scenario', async () => {
			live();
			await sheetOne({ vatusaRecordId: RECORD, location: 'sweatbox' });

			await save(TEACHER.cid, { ...FIELDS, location: 'live' });
			expect(vatusa.sent('update')[0].form).toMatchObject({ location: '1' });
			expect(await stored()).toMatchObject({ location: 'live', vatusaUpdateSince: null });

			await save(TEACHER.cid, {
				...FIELDS,
				revision: '1',
				location: 'sweatbox',
				scenario: 'plan-x-gc-1-s2',
				difficulty: 'hard'
			});
			const form = vatusa.sent('update')[1].form as Record<string, string>;
			expect(form.location).toBe('2');
			expect(form.notes).toContain('A busy evening, hard');
		});

		it('leaves a corrected place owed to VATUSA when it refuses', async () => {
			live();
			await sheetOne({ vatusaRecordId: RECORD, location: 'sweatbox' });
			vatusa.answer('update', { refuse: 'Made-up refusal' });
			await save(TEACHER.cid, { ...FIELDS, location: 'live' });
			expect(await stored()).toMatchObject({ location: 'live', vatusaUpdateSince: NOW });
		});
	});

	it('refuses notes too long for VATUSA, without trimming them', async () => {
		await sheetOne();
		const result = (await save(TEACHER.cid, {
			...FIELDS,
			generalComments: 'a'.repeat(66_000)
		})) as { status: number; error: string };
		expect(result.status).toBe(400);
		expect(result.error).toMatch(/^This is too long for VATUSA by about [\d,]+ characters\./);
		expect((await stored()).revision).toBe(0);
	});

	it('refuses a voided gradesheet with the same words to its teacher and to an admin, saving nothing', async () => {
		await sheetOne({
			voidedAt: NOW,
			voidedByCid: ADMIN,
			voidWrongStudent: false,
			voidReason: 'The connection dropped.'
		});
		const refusal = { status: 403, error: "A voided gradesheet can't be corrected." };

		expect(await save(TEACHER.cid, { ...FIELDS, generalComments: 'Mine.' })).toMatchObject(refusal);
		expect(
			await save(ADMIN, { ...FIELDS, generalComments: 'Mine.' }, ['training:admin'])
		).toMatchObject(refusal);
		expect((await stored()).generalComments).toBe('');
		expect((await stored()).revision).toBe(0);
	});

	it('refuses a correction made from an older revision, naming who changed it', async () => {
		await sheetOne({ revision: 1, correctedByCid: ADMIN, correctedAt: NOW });

		const result = await save(TEACHER.cid, { ...FIELDS, revision: '0', generalComments: 'Mine.' });

		expect(result).toMatchObject({ status: 409, error: STALE });
		expect((await stored()).generalComments).toBe('');
	});

	it('is a 404 for its teacher once their qualification has ended, and saves nothing', async () => {
		await sheetOne();
		await db
			.update(teacherQualificationsTable)
			.set({ endedAt: new Date('2026-11-12T12:00:00Z') })
			.where(eq(teacherQualificationsTable.cid, TEACHER.cid));
		expect(
			await save(TEACHER.cid, { ...FIELDS, revision: '0', generalComments: 'Mine.' })
		).toMatchObject({
			status: 404
		});
		expect((await stored()).generalComments).toBe('');
	});

	it('is a 404 for anyone who may not, and says why to a teacher who no longer may', async () => {
		await sheetOne();
		expect(await save(OTHER)).toMatchObject({ status: 404 });
		expect(await save(STUDENT.cid)).toMatchObject({ status: 404 });

		await sheetOne({
			id: 'sheet-2',
			lessonPlanId: 'plan-x-gc-2',
			filedAt: new Date('2026-11-11T15:00:00Z')
		});
		expect(await save(TEACHER.cid)).toMatchObject({ status: 403, error: CORRECTION_LATER_FILED });
		expect(await save(ADMIN, FIELDS, ['training:admin'])).toMatchObject({ status: 303 });

		await db.update(enrollmentsTable).set({ status: 'completed' });
		expect(await save(TEACHER.cid, FIELDS, [], 'sheet-2')).toMatchObject({
			status: 403,
			error: CORRECTION_CLOSED
		});
		expect(await save(ADMIN, FIELDS, ['training:admin'], 'sheet-2')).toMatchObject({ status: 303 });
	});

	it('tells the student who chose Discord that it was corrected, and nobody who did not', async () => {
		await sheetOne();
		await db.update(enrollmentsTable).set({ notificationPreference: 'discord' });
		await save(ADMIN, FIELDS, ['training:admin']);

		expect(larry.direct).toHaveLength(1);
		expect(larry.direct[0]).toMatchObject({ cid: STUDENT.cid });
		expect(JSON.stringify(larry.direct[0])).toContain('Your gradesheet for X-GC-1 was corrected');

		await db.update(enrollmentsTable).set({ notificationPreference: 'email' });
		await save(ADMIN, { ...FIELDS, revision: '1' }, ['training:admin']);
		expect(larry.direct).toHaveLength(1);
	});
});

describe('/gradesheets/[id]/correct and VATUSA', () => {
	it('updates the record at once with the whole body and date', async () => {
		live();
		await sheetOne({ vatusaRecordId: RECORD, location: 'sweatbox' });

		await save(TEACHER.cid, {
			...FIELDS,
			start: '2026-11-10T16:30:00.000Z',
			duration: '0:45',
			position: 'ZID_TWR'
		});

		const [call] = vatusa.sent('update');
		expect(call.id).toBe(RECORD);
		expect(call.form).toMatchObject({
			session_date: '2026-11-10 16:30',
			position: 'ZID_TWR',
			duration: '00:45'
		});
		expect((await stored()).vatusaUpdateSince).toBeNull();
	});

	it('keeps the correction owed when VATUSA refuses, to be sent again by the job', async () => {
		live();
		await sheetOne({ vatusaRecordId: RECORD, location: 'sweatbox' });
		vatusa.answer('update', { refuse: 'Made-up refusal' });

		const result = await save(TEACHER.cid);

		expect(result).toMatchObject({ status: 303 });
		expect(await stored()).toMatchObject({
			vatusaUpdateSince: NOW,
			vatusaMessage: 'Made-up refusal',
			generalComments: ''
		});
	});

	it('saves what VATUSA can’t take and says what it still shows', async () => {
		live();
		await sheetOne({ vatusaRecordId: RECORD, location: 'classroom' });

		await save(TEACHER.cid);

		expect((await stored()).vatusaStill).toEqual([{ field: 'location', shows: 'sweatbox' }]);
	});

	it('tells the training admins when VATUSA no longer holds the record, and files nothing', async () => {
		live();
		await sheetOne({ vatusaRecordId: 79_999 });

		await save(TEACHER.cid);

		expect(larry.notices()[0]).toMatchObject({
			title: 'Gradesheet record missing on VATUSA: Jo Rivera, X-GC-1'
		});
		expect(vatusa.sent('file')).toEqual([]);
		expect((await stored()).vatusaMissingAt).toEqual(NOW);
	});

	it('just saves one not filed yet: it is sent as it now is by the filing job', async () => {
		live();
		await sheetOne();

		await save(TEACHER.cid, { ...FIELDS, position: 'ZID_TWR' });

		expect(vatusa.calls).toEqual([]);
		expect(await stored()).toMatchObject({ position: 'ZID_TWR', vatusaUpdateSince: null });
	});

	it('is ours only in test mode: VATUSA is not called and nothing is owed', async () => {
		env = { ...env, VATUSA_API_KEY: 'made-up-key', CTRS_SUBMIT: 'test' } as unknown as Partial<Env>;
		await sheetOne({ vatusaRecordId: RECORD });

		await save(TEACHER.cid, { ...FIELDS, position: 'ZID_TWR' });

		expect(vatusa.calls).toEqual([]);
		expect(await stored()).toMatchObject({ position: 'ZID_TWR', vatusaUpdateSince: null });
	});
});
