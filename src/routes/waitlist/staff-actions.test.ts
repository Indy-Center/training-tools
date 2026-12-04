import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import type { Database } from '$lib/server/db';
import { testDb } from '$lib/server/test-db';
import { enrollmentsTable, type InsertEnrollment } from '$lib/db/schema/enrollments';
import { CMS_ENV, CMS_URL, fakeCms } from '$lib/testing/cms';
import { routeFetch } from '$lib/testing/fetch';
import {
	IDENTITY_ENV,
	IDENTITY_URL,
	identityBeside,
	testSession,
	type Reply
} from '$lib/testing/identity';
import { seedGradesheet, seedStudent } from '$lib/testing/seed';
import { actions, load } from './+page.server';

/**
 * Staff's actions on a request, each at a stage it isn't for, and Change next
 * lesson by staff, on the in-memory D1 with identity and the CMS faked at
 * `fetch`. Jira is left unconfigured: a refusal asks it nothing, and Change
 * next lesson never touches the card. Every person is made up.
 */

const ENV = { ...IDENTITY_ENV, ...CMS_ENV } as unknown as Partial<Env>;
const ADMIN = { cid: '3000001', name: 'Pat Admin' };
const AT_AUDIT = 'This request is at Audit, so it can only be completed.';

let db: Database;
let users: Record<string, Reply>;
let cms: ReturnType<typeof fakeCms>;
let outside: string[];

beforeEach(async () => {
	db = testDb();
	vi.spyOn(console, 'error').mockImplementation(() => {});
	vi.spyOn(console, 'warn').mockImplementation(() => {});
	vi.spyOn(console, 'log').mockImplementation(() => {});
	const seeded = await seedStudent(db, {
		request: { status: 'in-training', editionId: 'x-gc-v1', editionNumber: 1 }
	});
	users = seeded.users;
	cms = fakeCms();
	outside = [];
	const inner = identityBeside(routeFetch(cms), { users }).fetch;
	vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
		outside.push(String(input));
		return inner(input as never, init as never);
	});
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

const setRequest = (values: Partial<InsertEnrollment>) =>
	db.update(enrollmentsTable).set(values).where(eq(enrollmentsTable.id, 'req-1'));

const onFile = async () =>
	(await db.select().from(enrollmentsTable).where(eq(enrollmentsTable.id, 'req-1')))[0];

type Name = keyof typeof actions;

/** A POST to one of the page's actions, by someone holding `roles`. */
function post(
	action: Name,
	fields: Record<string, string>,
	roles: string[] = ['training:students:manage']
) {
	const body = new FormData();
	for (const [name, value] of Object.entries(fields)) body.set(name, value);
	return actions[action]!({
		locals: { db, session: testSession(ADMIN, roles) },
		platform: { env: ENV },
		request: new Request(`https://training.test/waitlist?/${action}`, { method: 'POST', body })
	} as unknown as Parameters<NonNullable<(typeof actions)[Name]>>[0]) as Promise<any>;
}

/** Only identity and the CMS were asked anything: no card, no message. */
const onlyReads = () =>
	outside.every((url) => url.startsWith(IDENTITY_URL) || url.startsWith(CMS_URL));

describe('/waitlist: staff actions at Audit', () => {
	beforeEach(() => setRequest({ status: 'certification-update' }));

	it.each<[Name, Record<string, string>, string]>([
		['assignVatusa', {}, 'sheetError'],
		['completeVatusa', {}, 'sheetError'],
		['assignTeacher', { teacher: '1000001' }, 'sheetError'],
		['changeTeacher', { teacher: '1000001' }, 'sheetError'],
		['changeNextLesson', { plan: 'plan-x-gc-2' }, 'sheetError'],
		['changeCourse', { course: 'T-RC' }, 'sheetError'],
		['removeStudent', { reason: 'no-response' }, 'sheetError'],
		['withdrawStudent', {}, 'sheetError'],
		['editAvailability', { availability: 'Weeknights' }, 'availabilityError'],
		['keepInLine', {}, 'sheetError'],
		['stopKeepingInLine', {}, 'sheetError']
	])('refuses %s: it can only be completed', async (action, fields, key) => {
		const before = await onFile();
		const result = await post(action, { id: 'req-1', ...fields });
		expect(result).toEqual({ status: 409, data: { [key]: AT_AUDIT } });
		expect(await onFile()).toEqual(before);
		expect(outside.filter((url) => url.includes('jira') || url.includes('larry'))).toEqual([]);
	});

	it.each<Name>(['assignTeacher', 'changeTeacher'])(
		'refuses %s with Audit’s 409 while identity is down, asking identity nothing',
		async (action) => {
			for (const cid of Object.keys(users)) users[cid] = 'down';
			const result = await post(action, { id: 'req-1', teacher: '1000001' });
			expect(result).toEqual({ status: 409, data: { sheetError: AT_AUDIT } });
			expect(outside).toEqual([]);
		}
	);
});

describe('/waitlist: staff actions at a stage they are not for', () => {
	it('refuses to assign a teacher to a student who has one', async () => {
		const result = await post('assignTeacher', { id: 'req-1', teacher: '1000001' });
		expect(result).toEqual({
			status: 409,
			data: { sheetError: 'That request is no longer on the waitlist.' }
		});
	});

	it('refuses to change the teacher of a student on the waitlist', async () => {
		await setRequest({ status: 'waitlist', teacher: null });
		const result = await post('changeTeacher', { id: 'req-1', teacher: '1000001' });
		expect(result).toEqual({
			status: 409,
			data: { sheetError: 'They have no teacher yet. Assign one instead.' }
		});
	});

	it.each<[string, Partial<InsertEnrollment>]>([
		['on the waitlist', { status: 'waitlist', teacher: null }],
		['at Rating Exam', { status: 'rating-exam' }],
		['at Needs CATP', { status: 'needs-catp' }],
		['without gradesheets', { editionId: null, editionNumber: null }],
		['whose gradesheets have ended', { gradesheetsEndedOn: '2026-11-01' }]
	])('refuses Change next lesson for a student %s', async (_, values) => {
		await setRequest(values);
		const result = await post('changeNextLesson', { id: 'req-1', plan: 'plan-x-gc-2' });
		expect(result).toEqual({
			status: 409,
			data: {
				sheetError: 'Change next lesson is for a student in training with gradesheets.'
			}
		});
		expect((await onFile()).nextLessonPlanId).toBeNull();
	});

	it.each<Name>(['withdrawStudent', 'assignVatusa', 'changeNextLesson'])(
		'says a closed request (%s) is gone, as today',
		async (action) => {
			await setRequest({ status: 'completed' });
			const result = await post(action, { id: 'req-1', plan: 'plan-x-gc-2' });
			expect(result).toEqual({
				status: 404,
				data: { sheetError: 'That request is no longer open. Reload the page.' }
			});
		}
	);
});

describe('/waitlist ?/changeNextLesson', () => {
	it('sets the next lesson by staff, telling neither teacher nor student', async () => {
		const result = await post('changeNextLesson', { id: 'req-1', plan: 'plan-x-gc-2' });
		expect(result).toEqual({
			sheetDone:
				'Jo Rivera’s next lesson is X-GC-2 Made-up lesson X-GC-2. They see it on their page.'
		});
		expect((await onFile()).nextLessonPlanId).toBe('plan-x-gc-2');
		expect(onlyReads()).toBe(true);
	});

	it('sets it even once every lesson plan is passed: any plan that is not the exam', async () => {
		await setRequest({ lessonPasses: { 'plan-x-gc-1': 's1', 'plan-x-gc-2': 's2' } });
		await post('changeNextLesson', { id: 'req-1', plan: 'plan-x-gc-1' });
		expect((await onFile()).nextLessonPlanId).toBe('plan-x-gc-1');
	});

	it.each([
		['the exam', 'plan-x-gc-ex'],
		['a plan not in the edition', 'plan-x-gc-9'],
		['no plan', '']
	])('refuses %s', async (_, plan) => {
		const result = await post('changeNextLesson', { id: 'req-1', plan });
		expect(result).toEqual({
			status: 400,
			data: { sheetError: 'Choose a lesson plan that is not the exam.' }
		});
		expect((await onFile()).nextLessonPlanId).toBeNull();
	});

	it('refuses with the CMS’s line while the edition can’t be read', async () => {
		cms.fail('down');
		const result = await post('changeNextLesson', { id: 'req-1', plan: 'plan-x-gc-2' });
		expect(result).toEqual({
			status: 503,
			data: { sheetError: "The CMS can't be read right now. Try again." }
		});
	});

	it('turns away staff without training:students:manage, before anything is read', async () => {
		await expect(
			post('changeNextLesson', { id: 'req-1', plan: 'plan-x-gc-2' }, ['training:teachers:manage'])
		).rejects.toMatchObject({ status: 303, location: '/' });
		expect((await onFile()).nextLessonPlanId).toBeNull();
	});
});

type Row = {
	id: string;
	offers: Record<string, boolean>;
	lesson: { code: string; repeat: boolean } | null;
	choices: { id: string; code: string; title: string }[];
};

async function rows(): Promise<Row[]> {
	const data = (await load({
		locals: { db, session: testSession(ADMIN, ['training:students:manage']) },
		platform: { env: ENV }
	} as unknown as Parameters<typeof load>[0])) as unknown as { sheet: { rows: Row[] } };
	return data.sheet.rows;
}

describe('/waitlist load: a row’s lesson and actions', () => {
	it('shows a gradesheet student in training at their next lesson, with Change next lesson', async () => {
		const [row] = await rows();
		expect(row.lesson).toEqual({ code: 'X-GC-1', repeat: false });
		expect(row.offers).toMatchObject({
			changeNextLesson: true,
			assignTeacher: false,
			changeTeacher: true
		});
		expect(row.choices).toEqual([
			{ id: 'plan-x-gc-1', code: 'X-GC-1', title: 'Made-up lesson X-GC-1' },
			{ id: 'plan-x-gc-2', code: 'X-GC-2', title: 'Made-up lesson X-GC-2' }
		]);
	});

	it('marks a lesson they are repeating', async () => {
		await seedGradesheet(db, { result: 'not-passed' });
		await setRequest({ nextLessonPlanId: 'plan-x-gc-1' });
		const [row] = await rows();
		expect(row.lesson).toEqual({ code: 'X-GC-1', repeat: true });
	});

	it('keeps the status, and offers no Change next lesson, for a student without gradesheets', async () => {
		await setRequest({ editionId: null, editionNumber: null });
		const [row] = await rows();
		expect(row.lesson).toBeNull();
		expect(row.offers.changeNextLesson).toBe(false);
		expect(row.choices).toEqual([]);
		expect(cms.calls.filter((call) => call.read === 'edition')).toEqual([]);
	});

	it('offers a student on the waitlist a teacher, not a change of one', async () => {
		await setRequest({ status: 'waitlist', teacher: null });
		const [row] = await rows();
		expect(row.lesson).toBeNull();
		expect(row.offers).toMatchObject({
			assignTeacher: true,
			changeTeacher: false,
			changeNextLesson: false,
			withdrawStudent: true,
			removeStudent: true
		});
	});
});
