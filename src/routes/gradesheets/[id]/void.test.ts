import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import type { Database } from '$lib/server/db';
import { testDb } from '$lib/server/test-db';
import { enrollmentsTable } from '$lib/db/schema/enrollments';
import {
	gradesheetsTable,
	type InsertGradesheet,
	type MetEarlierLine
} from '$lib/db/schema/gradesheets';
import { gradesheetLink, gradesheetRecord } from '$lib/gradesheet-ctrs';
import { CORRECTION_STALE } from '$lib/server/lessons/corrections';
import { VOID_NOT_ADMIN } from '$lib/server/lessons/voiding';
import { routeFetch } from '$lib/testing/fetch';
import { testSession } from '$lib/testing/identity';
import { fakeLarry } from '$lib/testing/larry';
import { describeNamedActions } from '$lib/testing/named-actions';
import { rosterMember, seedGradesheet, seedStudent, STUDENT, TEACHER } from '$lib/testing/seed';
import { rosterMembersTable } from '$lib/db/schema/roster';
import { fakeVatusaRecords } from '$lib/testing/vatusa';
import { actions, load } from './+page.server';
import page from './+page.svelte?raw';
import correctPage from './correct/+page.svelte?raw';

/**
 * Voiding from `/gradesheets/[id]`: who is offered it and who is refused, what
 * its page shows each reader of a voided gradesheet, and the action's whole
 * effect, on the in-memory D1 with VATUSA and larry faked. Every person and
 * lesson is made up.
 */

describeNamedActions('/gradesheets/[id]', actions, ['void']);

const ADMIN = '1000900';
const RECORD = 70_001;
const NOW = new Date('2026-11-12T12:00:00Z');
const REASON = 'The connection dropped ten minutes in.';
const point = (position: number) => ({ position, number: position, label: `P${position}` });
const scale = [1, 2, 3].map((p) => ({ ...point(p), description: '' }));
const line = (mark: number) => ({
	taskId: 't1',
	number: '1.1',
	name: 'Made-up task',
	required: true,
	mark: point(mark),
	reason: null,
	comment: ''
});

let db: Database;
let vatusa: ReturnType<typeof fakeVatusaRecords>;
let larry: ReturnType<typeof fakeLarry>;
let env: Partial<Env>;
const live = () => {
	env = { ...env, VATUSA_API_KEY: 'made-up-key', CTRS_SUBMIT: 'live' } as Partial<Env>;
};

const FORM = { revision: '0', what: 'other', why: REASON };

function event(cid: string, roles: string[], form: Record<string, string> = FORM, id = 'sheet-1') {
	const url = new URL(`https://training.example.com/gradesheets/${id}`);
	const body = new FormData();
	for (const [key, value] of Object.entries(form)) body.set(key, value);
	return {
		locals: { db, session: testSession({ cid }, roles) },
		url,
		params: { id },
		platform: { env },
		request: new Request(url, { method: 'POST', body })
	};
}

async function answer(call: () => unknown) {
	try {
		const result = (await call()) as { status?: number; data?: unknown };
		return result?.status !== undefined && result.data
			? { status: result.status, ...(result.data as object) }
			: result;
	} catch (thrown) {
		return thrown as { status: number };
	}
}

const voidAs = (cid: string, roles: string[] = ['training:admin'], form = FORM, id = 'sheet-1') =>
	answer(() =>
		actions.void(event(cid, roles, form, id) as unknown as Parameters<typeof actions.void>[0])
	);
const loadAs = (cid: string, roles: string[] = [], id = 'sheet-1') =>
	answer(() =>
		load({
			locals: { db, session: testSession({ cid }, roles) },
			params: { id },
			url: new URL(`https://training.example.com/gradesheets/${id}`)
		} as unknown as Parameters<typeof load>[0])
	) as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any

const stored = async (id = 'sheet-1') =>
	(await db.query.gradesheetsTable.findFirst({ where: eq(gradesheetsTable.id, id) }))!;
const request = async () => (await db.select().from(enrollmentsTable))[0];

/** X-GC-1 at the minimum, so passed, and the plan recorded as passed by it. */
const sheetOne = (over: Partial<InsertGradesheet> = {}) =>
	seedGradesheet(db, {
		scale,
		lines: [line(3)],
		result: 'passed',
		vatusaRecordId: RECORD,
		...over
	});

beforeEach(async () => {
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(NOW);
	db = testDb();
	vi.spyOn(console, 'error').mockImplementation(() => {});
	vi.spyOn(console, 'warn').mockImplementation(() => {});
	larry = fakeLarry();
	vatusa = fakeVatusaRecords({
		[STUDENT.cid]: [{ id: RECORD, notes: `Taught. ${gradesheetLink('sheet-1')}` }]
	});
	vi.stubGlobal('fetch', routeFetch(vatusa));
	env = { LARRY: larry.binding } as unknown as Partial<Env>;
	await seedStudent(db, {
		request: { status: 'in-training', lessonPasses: { 'plan-x-gc-1': 'sheet-1' } }
	});
	await db.insert(rosterMembersTable).values(
		rosterMember({
			cid: ADMIN,
			firstName: 'Ada',
			lastName: 'Admin',
			rating: 5,
			ratingShort: 'C1'
		})
	);
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe('the notices', () => {
	it('mention the card only to say its move is stopped', () => {
		for (const source of [page, correctPage]) {
			const words = source.replace(/<script[\s\S]*?<\/script>/g, '');
			const cards = words.match(/[^.\n]*\bcard\b[^.\n]*/gi) ?? [];
			expect(cards.map((c) => c.trim())).toEqual(
				cards.map(() =>
					expect.stringMatching(/^(\{#if.*\})?\s*(The )?card move waiting on this pass is stopped$/)
				)
			);
		}
		expect(page).toContain('next lesson doesn’t change here.');
		expect(correctPage).toContain('next lesson doesn’t change here.');
	});
});

describe('who is offered Void', () => {
	it('offers it to a training admin on a gradesheet not yet voided, and to nobody else', async () => {
		await sheetOne();
		const admin = await loadAs(ADMIN, ['training:admin']);
		expect(admin.actions).toMatchObject({ void: true });
		expect(admin.revision).toBe(0);
		expect((await loadAs(TEACHER.cid)).actions).toMatchObject({ void: false });
		expect((await loadAs(STUDENT.cid)).actions).toMatchObject({ void: false });
	});

	it('offers nothing on one already voided', async () => {
		await sheetOne({
			voidedAt: NOW,
			voidedByCid: ADMIN,
			voidReason: REASON,
			voidWrongStudent: false
		});
		expect((await loadAs(ADMIN, ['training:admin'])).actions).toMatchObject({
			void: false,
			correct: null
		});
	});
});

describe('the void action', () => {
	it('refuses everyone but a training admin with a 403, changing nothing', async () => {
		await sheetOne();
		const refusal = { status: 403, error: VOID_NOT_ADMIN };
		expect(await voidAs(TEACHER.cid, [])).toEqual(refusal);
		expect(await voidAs(STUDENT.cid, [])).toEqual(refusal);
		expect(await voidAs('1000800', ['training:students:manage'])).toEqual(refusal);

		expect((await stored()).voidedAt).toBeNull();
		expect(vatusa.sent('delete')).toEqual([]);
	});

	it('voids a gradesheet of a course the request has left alone: passes, revision and other lessons stay', async () => {
		await sheetOne();
		await sheetOne({
			id: 'sheet-2',
			startedAt: new Date('2026-11-11T15:00:00Z'),
			filedAt: new Date('2026-11-11T15:00:00Z'),
			result: 'neutral',
			vatusaRecordId: null
		});
		await db
			.update(enrollmentsTable)
			.set({ course: 'S-LC', lessonPasses: { 'plan-new': 'sheet-new' }, revision: 4 });

		const result = await voidAs(ADMIN);

		expect(result).toMatchObject({
			voided: { planCode: 'X-GC-1', noLongerPassed: false, cardStopped: false }
		});
		expect(await stored()).toMatchObject({ revision: 1, voidReason: REASON });
		expect((await stored()).voidedAt).not.toBeNull();
		expect(await stored('sheet-2')).toMatchObject({
			result: 'neutral',
			revision: 0,
			voidedAt: null
		});
		expect(await request()).toMatchObject({
			lessonPasses: { 'plan-new': 'sheet-new' },
			revision: 4
		});
	});

	it('is a 404 for a gradesheet that doesn’t exist', async () => {
		expect(await voidAs(ADMIN, ['training:admin'], FORM, 'nope')).toMatchObject({ status: 404 });
	});

	it('asks what was wrong and why, both, with a 400', async () => {
		await sheetOne();
		expect(await voidAs(ADMIN, ['training:admin'], { ...FORM, what: '', why: ' ' })).toEqual({
			status: 400,
			errors: { what: 'Choose one.', why: 'Say why.' },
			values: { what: '', why: ' ' }
		});
		expect((await stored()).voidedAt).toBeNull();
	});

	it('refuses with the stale message, a 409, when it changed since the page loaded', async () => {
		await sheetOne({ revision: 1 });
		expect(await voidAs(ADMIN, ['training:admin'], { ...FORM, revision: '0' })).toEqual({
			status: 409,
			error: CORRECTION_STALE
		});
		expect((await stored()).voidedAt).toBeNull();
	});

	it('refuses a second void the same way, and can’t be undone', async () => {
		await sheetOne();
		await voidAs(ADMIN);
		expect(await voidAs(ADMIN, ['training:admin'], { ...FORM, revision: '1' })).toEqual({
			status: 409,
			error: CORRECTION_STALE
		});
		expect((await stored()).voidReason).toBe(REASON);
	});

	it('marks it voided with who, when, what and why, deletes VATUSA’s record, and recalculates passing', async () => {
		live();
		await sheetOne();
		await seedGradesheet(db, {
			id: 'sheet-2',
			scale,
			lines: [line(3)],
			result: 'neutral',
			startedAt: new Date('2026-11-11T15:00:00Z'),
			filedAt: new Date('2026-11-11T15:00:00Z'),
			nextLessonPlanId: 'plan-x-gc-2'
		});

		const result = await voidAs(ADMIN);

		expect(result).toEqual({
			voided: { planCode: 'X-GC-1', noLongerPassed: false, cardStopped: false }
		});
		expect(await stored()).toMatchObject({
			voidedAt: NOW,
			voidedByCid: ADMIN,
			voidWrongStudent: false,
			voidReason: REASON,
			vatusaGoneAt: NOW
		});
		expect(vatusa.sent('delete').map((call) => call.id)).toEqual([RECORD]);
		// The repeat now earns the pass, and says so.
		expect((await stored('sheet-2')).result).toBe('passed');
		expect((await request()).lessonPasses).toEqual({ 'plan-x-gc-1': 'sheet-2' });
	});

	it('turns a repeat incomplete when the earlier lesson that met its required task is voided', async () => {
		await sheetOne({
			lines: [line(3), { ...line(3), taskId: 't2', number: '1.2' }]
		});
		// The repeat graded task 1 again and left task 2 to the first lesson: its hidden line.
		await seedGradesheet(db, {
			id: 'sheet-2',
			scale,
			lines: [
				line(3),
				{
					taskId: 't2',
					number: '1.2',
					name: 'Made-up task',
					required: true,
					mark: null,
					metBy: 'sheet-1'
				}
			],
			result: 'passed',
			startedAt: new Date('2026-11-11T15:00:00Z'),
			filedAt: new Date('2026-11-11T15:00:00Z')
		});

		expect(await voidAs(ADMIN)).toEqual({
			voided: { planCode: 'X-GC-1', noLongerPassed: true, cardStopped: false }
		});

		expect((await stored('sheet-2')).result).toBe('incomplete');
		expect((await request()).lessonPasses).toEqual({});
	});

	it('keeps a pass another lesson earned: the repeat turns incomplete, its VATUSA record is behind, the plan stays passed', async () => {
		live();
		// The first lesson met task 2 and not task 1; the repeat left task 2 to it and passed.
		await sheetOne({
			lines: [
				{ ...line(1), reason: 'skill', comment: 'A made-up slip.' },
				{ ...line(3), taskId: 't2', number: '1.2' }
			],
			result: 'not-passed'
		});
		await seedGradesheet(db, {
			id: 'sheet-2',
			scale,
			lines: [
				line(3),
				{
					taskId: 't2',
					number: '1.2',
					name: 'Made-up task',
					required: true,
					mark: null,
					metBy: 'sheet-1'
				}
			],
			result: 'passed',
			vatusaRecordId: 70_002,
			startedAt: new Date('2026-11-11T15:00:00Z'),
			filedAt: new Date('2026-11-11T15:00:00Z')
		});
		await db.update(enrollmentsTable).set({ lessonPasses: { 'plan-x-gc-1': 'sheet-2' } });

		expect(await voidAs(ADMIN)).toEqual({
			voided: { planCode: 'X-GC-1', noLongerPassed: false, cardStopped: false }
		});

		expect(await stored('sheet-2')).toMatchObject({
			result: 'incomplete',
			vatusaUpdateSince: NOW,
			revision: 0
		});
		expect((await request()).lessonPasses).toEqual({ 'plan-x-gc-1': 'sheet-2' });
	});

	describe('a repeat whose hidden line’s task the void leaves met nowhere', () => {
		const second = {
			taskId: 't2',
			number: '1.2',
			name: 'Made-up second task',
			required: true,
			reason: null,
			comment: ''
		};
		const hiddenSecond: MetEarlierLine = {
			taskId: 't2',
			number: '1.2',
			name: 'Made-up second task',
			required: true,
			mark: null,
			metBy: 'sheet-1'
		};
		const repeatAt = new Date('2026-11-11T15:00:00Z');
		/** The first lesson meets both tasks; the repeat grades task 1 and leaves task 2 to it. */
		async function seedRepeat(over: Partial<InsertGradesheet> = {}) {
			await sheetOne({ lines: [line(3), { ...second, mark: point(3) }] });
			await seedGradesheet(db, {
				id: 'sheet-2',
				scale,
				lines: [hiddenSecond, line(3)],
				result: 'passed',
				vatusaRecordId: 70_002,
				startedAt: repeatAt,
				filedAt: repeatAt,
				...over
			});
		}

		it('shows the task on the repeat as not observed, in its place, and its VATUSA notes list it', async () => {
			await seedRepeat();
			const before = await loadAs(STUDENT.cid, [], 'sheet-2');
			expect(before.sheet.lines.map((l: { number: string }) => l.number)).toEqual(['1.1']);

			await voidAs(ADMIN);

			const after = await loadAs(STUDENT.cid, [], 'sheet-2');
			expect(after.sheet.result).toBe('incomplete');
			const shown = { required: true, reason: null, comment: '' };
			expect(after.sheet.lines).toEqual([
				{ ...shown, number: '1.2', name: 'Made-up second task', mark: 'not-observed' },
				{ ...shown, number: '1.1', name: 'Made-up task', mark: point(3) }
			]);
			expect(gradesheetRecord(await stored('sheet-2')).record.notes).toContain(
				'<p><b>Not observed</b></p><ul><li>1.2 Made-up second task</li></ul>'
			);
		});

		it('marks its VATUSA record for an update even where its result doesn’t change', async () => {
			live();
			// Not passed already, on task 1: it stays not passed.
			await seedRepeat({
				lines: [hiddenSecond, { ...line(1), reason: 'skill', comment: 'A made-up slip.' }],
				result: 'not-passed'
			});

			await voidAs(ADMIN);

			expect(await stored('sheet-2')).toMatchObject({
				result: 'not-passed',
				lines: [{ ...second, mark: 'not-observed' }, expect.objectContaining({ taskId: 't1' })],
				vatusaUpdateSince: NOW,
				revision: 0
			});
		});

		it('leaves the line hidden while another earlier lesson still meets its task', async () => {
			await seedRepeat();
			await seedGradesheet(db, {
				id: 'sheet-0',
				scale,
				lines: [line(1), { ...second, mark: point(3) }],
				result: 'not-passed',
				startedAt: new Date('2026-11-09T15:00:00Z'),
				filedAt: new Date('2026-11-09T15:00:00Z')
			});

			expect((await loadAs(ADMIN, ['training:admin'])).noLongerMet).toEqual([]);
			await voidAs(ADMIN);

			expect((await stored('sheet-2')).lines).toEqual([hiddenSecond, line(3)]);
			expect((await stored('sheet-2')).result).toBe('passed');
		});

		it('warns the admin in the dialog, one line per lesson and task, and nobody else is sent it', async () => {
			await seedRepeat();
			expect((await loadAs(ADMIN, ['training:admin'])).noLongerMet).toEqual([
				{ id: 'sheet-2', planCode: 'X-GC-1', startedAt: repeatAt, task: '1.2 Made-up second task' }
			]);
			expect((await loadAs(TEACHER.cid)).noLongerMet).toEqual([]);
			// The repeat's own page warns of nothing: no lesson stands on it.
			expect((await loadAs(ADMIN, ['training:admin'], 'sheet-2')).noLongerMet).toEqual([]);
		});

		it('words the warning before the dialog’s fields, outside its checks', () => {
			const dialog = page.slice(page.indexOf('<Modal bind:open={voiding}'));
			const warning = dialog.indexOf('Voiding this makes {line.planCode}, <Time');
			expect(warning).toBeGreaterThan(-1);
			expect(dialog.slice(warning)).toMatch(
				/^Voiding this makes \{line\.planCode\}, <Time value=\{line\.startedAt\} show="date" \/> Incomplete:\s+\{line\.task\} will no longer be met\./
			);
			expect(warning).toBeLessThan(dialog.indexOf('<Fieldset legend="What was wrong"'));
		});
	});

	it('turns a repeat that was neutral into a not-passed one, the pass gone', async () => {
		await sheetOne();
		await seedGradesheet(db, {
			id: 'sheet-2',
			scale,
			lines: [{ ...line(1), reason: 'skill', comment: 'A made-up slip.' }],
			result: 'neutral',
			startedAt: new Date('2026-11-11T15:00:00Z'),
			filedAt: new Date('2026-11-11T15:00:00Z')
		});

		await voidAs(ADMIN);

		expect((await stored('sheet-2')).result).toBe('not-passed');
		expect((await request()).lessonPasses).toEqual({});
	});

	it('says when the plan is no longer passed and its card move is stopped, and leaves next and the card as they were', async () => {
		live();
		await sheetOne({ endsCourse: 'rating-exam' });
		await db.update(enrollmentsTable).set({ nextLessonPlanId: 'plan-x-gc-2' });

		expect(await voidAs(ADMIN)).toEqual({
			voided: { planCode: 'X-GC-1', noLongerPassed: true, cardStopped: true }
		});
		expect((await stored()).cardStoppedAt).toEqual(NOW);

		const after = await request();
		expect(after.lessonPasses).toEqual({});
		expect(after.nextLessonPlanId).toBe('plan-x-gc-2');
		expect(after.status).toBe('in-training');
	});

	it('records filing for the wrong student as its own kind', async () => {
		live();
		await sheetOne();
		await voidAs(ADMIN, ['training:admin'], { ...FORM, what: 'student' });
		expect((await stored()).voidWrongStudent).toBe(true);
	});

	it('still voids it when VATUSA fails, leaving the delete owed to the job', async () => {
		live();
		await sheetOne();
		vatusa.answer('delete', { refuse: 'Made-up refusal', status: 500 });

		expect(await voidAs(ADMIN)).toMatchObject({ voided: { planCode: 'X-GC-1' } });
		expect(await stored()).toMatchObject({
			vatusaGoneAt: null,
			vatusaMessage: 'Made-up refusal'
		});
		const page = await loadAs(ADMIN, ['training:admin']);
		expect(page.vatusa).toEqual({ state: 'deleting', message: 'Made-up refusal' });
	});

	it('searches for one not filed yet by its link, deletes it if found and never files it', async () => {
		live();
		await sheetOne({ vatusaRecordId: null });
		await voidAs(ADMIN);
		expect(vatusa.sent('delete').map((call) => call.id)).toEqual([RECORD]);
		expect(vatusa.sent('file')).toEqual([]);
	});

	it('calls VATUSA’s delete never in test mode, and stays owed', async () => {
		env = { ...env, VATUSA_API_KEY: 'made-up-key', CTRS_SUBMIT: 'test' } as unknown as Partial<Env>;
		await sheetOne();

		expect(await voidAs(ADMIN)).toMatchObject({ voided: {} });
		expect(vatusa.calls).toEqual([]);
		expect(vatusa.records(STUDENT.cid)).toHaveLength(1);
		expect((await stored()).voidedAt).toEqual(NOW);
	});

	it('doesn’t move the card for one that ended the course', async () => {
		live();
		await sheetOne({ endsCourse: 'certification-update' });
		await voidAs(ADMIN);
		expect((await stored()).cardMovedAt).toBeNull();
		expect((await request()).status).toBe('in-training');
	});
});

describe('who is told', () => {
	it('tells its student if they chose Discord, and its teacher, never with the reason', async () => {
		live();
		await db.update(enrollmentsTable).set({ notificationPreference: 'discord' });
		await sheetOne();
		await voidAs(ADMIN);

		const told = larry.direct.map((message) => message.cid).sort();
		expect(told).toEqual([STUDENT.cid, TEACHER.cid].sort());
		expect(JSON.stringify(larry.direct)).not.toContain(REASON);
		expect(JSON.stringify(larry.direct)).toContain('was voided');
	});

	it('doesn’t tell a student who chose email, but tells the teacher', async () => {
		live();
		await db.update(enrollmentsTable).set({ notificationPreference: 'email' });
		await sheetOne();
		await voidAs(ADMIN);
		expect(larry.direct.map((message) => message.cid)).toEqual([TEACHER.cid]);
	});

	it('links the student’s name, for the teacher, to the request’s page', async () => {
		live();
		await sheetOne();
		await voidAs(ADMIN);
		const [embed] = larry.direct[0].embeds ?? [];
		expect(embed.fields?.find((field) => field.name === 'Student')?.value).toBe(
			`[${STUDENT.firstName} ${STUDENT.lastName}](https://training.flyindycenter.com/students/${STUDENT.cid}/enrollments/TRK-1) (${STUDENT.cid})`
		);
	});

	it('doesn’t tell a student when it was filed for the wrong student', async () => {
		live();
		await db.update(enrollmentsTable).set({ notificationPreference: 'discord' });
		await sheetOne();
		await voidAs(ADMIN, ['training:admin'], { ...FORM, what: 'student' });
		expect(larry.direct.map((message) => message.cid)).toEqual([TEACHER.cid]);
	});
});

describe('who still reads a voided gradesheet', () => {
	const voided = (wrongStudent: boolean) =>
		sheetOne({
			voidedAt: NOW,
			voidedByCid: ADMIN,
			voidReason: REASON,
			voidWrongStudent: wrongStudent,
			vatusaGoneAt: NOW,
			endsCourse: 'rating-exam'
		});

	it('shows staff who voided it, when, why and what was wrong, and where VATUSA stands', async () => {
		await voided(true);
		const page = await loadAs(ADMIN, ['training:admin']);
		expect(page.voided).toEqual({
			staff: true,
			by: 'Ada Admin',
			at: NOW,
			reason: REASON,
			wrongStudent: true
		});
		expect(page.vatusa).toEqual({ state: 'deleted' });
	});

	it('says it was filed for the wrong student once, even when the reason already says so', async () => {
		await voided(true);
		await db.update(gradesheetsTable).set({ voidReason: 'Made-up: filed for the wrong student.' });
		const page = await loadAs(ADMIN, ['training:admin']);
		expect(page.voided).toMatchObject({ wrongStudent: false });
	});

	it('says whether VATUSA holds a record of it, for the void dialog', async () => {
		await sheetOne();
		expect(await loadAs(ADMIN, ['training:admin'])).toMatchObject({ onVatusa: true });
		await db.update(gradesheetsTable).set({ vatusaRecordId: null });
		expect(await loadAs(ADMIN, ['training:admin'])).toMatchObject({ onVatusa: false });
	});

	it('shows its student that it doesn’t count, without the reason, who or anything for staff', async () => {
		await voided(false);
		const page = await loadAs(STUDENT.cid);
		expect(page.voided).toEqual({ staff: false });
		expect(page.own).toBe(true);
		expect(JSON.stringify(page)).not.toContain(REASON);
		expect(page.vatusa).toBeNull();
		expect(page.actions).toMatchObject({ void: false, correct: null });
	});

	it('shows a teacher who isn’t staff the same, without the reason', async () => {
		await voided(false);
		const page = await loadAs(TEACHER.cid);
		expect(page.voided).toEqual({ staff: false });
		expect(JSON.stringify(page)).not.toContain(REASON);
	});

	it('shows a teacher who manages students, but is no training admin, no reason either', async () => {
		await voided(false);
		const page = await loadAs(TEACHER.cid, ['training:students:manage']);
		expect(page.voided).toEqual({ staff: false });
		expect(page.vatusa).toBeNull();
		expect(JSON.stringify(page)).not.toContain(REASON);
	});

	it('is a 404 for its student when it was filed for the wrong student', async () => {
		await voided(true);
		expect(await loadAs(STUDENT.cid)).toMatchObject({ status: 404 });
		// But staff always see it.
		expect(await loadAs(ADMIN, ['training:admin'])).toMatchObject({ own: false });
	});
});
