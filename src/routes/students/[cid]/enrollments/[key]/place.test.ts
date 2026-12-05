import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import type { Database } from '$lib/server/db';
import { testDb } from '$lib/server/test-db';
import { loggedRequestEvents } from '$lib/testing/activity';
import { enrollmentsTable, type InsertEnrollment } from '$lib/db/schema/enrollments';
import { CMS_ENV, fakeCms, fakeEdition, fakeGradePoint, fakeScale } from '$lib/testing/cms';
import { routeFetch } from '$lib/testing/fetch';
import { IDENTITY_ENV, identityBeside, testSession, type Reply } from '$lib/testing/identity';
import { JIRA_ENV, fakeBoard } from '$lib/testing/jira';
import { seedStudent } from '$lib/testing/seed';
import { actions, load } from './+page.server';
import { load as loadReport } from './report/+page.server';

/**
 * Placing a student at a lesson plan from their request's page, on the
 * in-memory D1 with identity, the CMS and the board faked at `fetch`. The
 * request (`req-1`, card `TRK-1`) is S-GC's; its kept edition is the CMS
 * fake's X-GC edition 1 (X-GC-1, X-GC-2, the exam X-GC-EX), and the course's
 * current edition is S-GC's edition 1, whose plans are S-GC-1, S-GC-2 and
 * S-GC-EX. Every person is made up.
 */

const ENV = { ...IDENTITY_ENV, ...CMS_ENV, ...JIRA_ENV } as unknown as Partial<Env>;
const ADMIN = { cid: '3000001', name: 'Pat Admin' };
const NOW = new Date('2026-12-01T15:00:00Z');

let db: Database;
let users: Record<string, Reply>;
let cms: ReturnType<typeof fakeCms>;
let trk: ReturnType<typeof fakeBoard>;

function useCms(editions = [fakeEdition(), fakeEdition({ course: { code: 'S-GC' } })]) {
	cms = fakeCms({ editions });
	vi.stubGlobal('fetch', identityBeside(routeFetch(cms, trk), { users }).fetch);
}

beforeEach(async () => {
	db = testDb();
	vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
	vi.spyOn(console, 'error').mockImplementation(() => {});
	vi.spyOn(console, 'warn').mockImplementation(() => {});
	vi.spyOn(console, 'log').mockImplementation(() => {});
	const seeded = await seedStudent(db, {
		request: { status: 'in-training', editionId: 'x-gc-v1', editionNumber: 1 }
	});
	users = seeded.users;
	trk = fakeBoard({ 'TRK-1': { status: 'In Training' } });
	useCms();
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

const setRequest = (values: Partial<InsertEnrollment>) =>
	db.update(enrollmentsTable).set(values).where(eq(enrollmentsTable.id, 'req-1'));

const onFile = async () =>
	(await db.select().from(enrollmentsTable).where(eq(enrollmentsTable.id, 'req-1')))[0];

/** A POST to `?/place`, by someone holding `roles`. */
function place(
	fields: Record<string, string>,
	roles: string[] = ['training:students:manage']
): Promise<any> {
	const body = new FormData();
	for (const [name, value] of Object.entries({ id: 'req-1', revision: '0', ...fields })) {
		body.set(name, value);
	}
	return actions.place!({
		locals: { db, session: testSession(ADMIN, roles) },
		platform: { env: ENV },
		params: { cid: '1000100', key: 'TRK-1' },
		request: new Request('https://training.test/students/1000100/enrollments/TRK-1?/place', {
			method: 'POST',
			body
		})
	} as unknown as Parameters<NonNullable<typeof actions.place>>[0]) as Promise<any>;
}

const WHY = 'Came to us rated S1 from another facility.';

/** What placing writes, as a row reads it. */
const placing = (row: Awaited<ReturnType<typeof onFile>>) => ({
	placedPlanId: row.placedPlanId,
	placedReason: row.placedReason,
	placedBy: row.placedBy,
	placedAt: row.placedAt,
	creditedPlanIds: row.creditedPlanIds,
	nextLessonPlanId: row.nextLessonPlanId,
	revision: row.revision
});

describe('?/place: placing a student in training', () => {
	it('places them at a lesson plan: the plans before it credited, next become it, noted on the card without the reason', async () => {
		const result = await place({ plan: 'plan-x-gc-2', why: `  ${WHY}  ` });

		expect(result).toEqual({
			sheetDone:
				'Jo Rivera is placed at X-GC-2 Made-up lesson X-GC-2. The lesson plans before it are credited.'
		});
		expect(placing(await onFile())).toEqual({
			placedPlanId: 'plan-x-gc-2',
			placedReason: WHY,
			placedBy: ADMIN.cid,
			placedAt: NOW,
			creditedPlanIds: ['plan-x-gc-1'],
			nextLessonPlanId: 'plan-x-gc-2',
			revision: 1
		});
		expect(trk.comments('TRK-1')).toEqual([
			'Placed at X-GC-2 by Pat Admin. The lesson plans before it are credited. (through training.flyindycenter.com)'
		]);
		expect(trk.comments('TRK-1').join('\n')).not.toContain(WHY);
	});

	it('places them again, back to the first plan: credits follow the latest, and passed plans stay passed', async () => {
		await setRequest({ lessonPasses: { 'plan-x-gc-2': 'sheet-1' } });
		await place({ plan: 'plan-x-gc-2', why: WHY });
		const again = await place({ plan: 'plan-x-gc-1', why: 'Rusty: start again.', revision: '1' });

		expect(again).toEqual({
			sheetDone:
				'Jo Rivera is placed at X-GC-1 Made-up lesson X-GC-1. The lesson plans before it are credited.'
		});
		const row = await onFile();
		expect(placing(row)).toMatchObject({
			placedPlanId: 'plan-x-gc-1',
			placedReason: 'Rusty: start again.',
			creditedPlanIds: [],
			nextLessonPlanId: 'plan-x-gc-1',
			revision: 2
		});
		expect(row.lessonPasses).toEqual({ 'plan-x-gc-2': 'sheet-1' });
		// The edition kept stays: placing never changes one.
		expect(row.editionId).toBe('x-gc-v1');
	});

	it('refuses the older of two saves made from one revision, and nothing of it is written', async () => {
		await place({ plan: 'plan-x-gc-2', why: WHY });
		const older = await place({ plan: 'plan-x-gc-1', why: 'Another admin’s reason.' });

		expect(older).toEqual({
			status: 409,
			data: { sheetError: 'This request was changed since you opened it. Reload to see it.' }
		});
		expect(placing(await onFile())).toMatchObject({
			placedPlanId: 'plan-x-gc-2',
			placedReason: WHY,
			creditedPlanIds: ['plan-x-gc-1'],
			revision: 1
		});
		expect(trk.comments('TRK-1')).toHaveLength(1);
	});

	it('refuses a save without a revision as stale', async () => {
		const result = await place({ plan: 'plan-x-gc-2', why: WHY, revision: '' });
		expect(result).toEqual({
			status: 409,
			data: { sheetError: 'This request was changed since you opened it. Reload to see it.' }
		});
		expect((await onFile()).placedPlanId).toBeNull();
	});

	it.each([
		['the exam', 'plan-x-gc-ex'],
		['a plan not in the edition', 'plan-s-gc-2'],
		['no plan', '']
	])('refuses %s', async (_, plan) => {
		const result = await place({ plan, why: WHY });
		expect(result).toEqual({
			status: 400,
			data: { sheetError: 'Choose a lesson plan that is not the exam.' }
		});
		expect(placing(await onFile()).revision).toBe(0);
	});

	it('refuses without a reason', async () => {
		const result = await place({ plan: 'plan-x-gc-2', why: '   ' });
		expect(result).toEqual({ status: 400, data: { sheetError: 'Say why.' } });
		expect((await onFile()).placedPlanId).toBeNull();
		expect(await loggedRequestEvents(db)).toEqual([]);
	});

	it('logs it on the student under the placer, the reason kept apart from the note', async () => {
		await place({ plan: 'plan-x-gc-2', why: WHY });

		expect(await loggedRequestEvents(db)).toMatchObject([
			{
				cid: '1000100',
				event: 'request.placed',
				actor: ADMIN.cid,
				detail: { note: 'X-GC-2', reason: WHY }
			}
		]);
	});

	it('logs nothing for a placing refused as stale', async () => {
		await place({ plan: 'plan-x-gc-2', why: WHY });
		await place({ plan: 'plan-x-gc-1', why: WHY, revision: '0' });
		expect(await loggedRequestEvents(db)).toHaveLength(1);
	});

	it('refuses with the CMS’s line while the edition can’t be read', async () => {
		cms.fail('down');
		const result = await place({ plan: 'plan-x-gc-2', why: WHY });
		expect(result).toEqual({
			status: 503,
			data: { sheetError: "The CMS can't be read right now. Try again." }
		});
		expect((await onFile()).placedPlanId).toBeNull();
	});

	it('places them though Jira is down: the card’s note is the only thing lost', async () => {
		trk.fail(() => true, 'down');
		const result = await place({ plan: 'plan-x-gc-2', why: WHY });
		expect(result).toHaveProperty('sheetDone');
		expect((await onFile()).placedPlanId).toBe('plan-x-gc-2');
	});

	it('turns away someone without training:students:manage, before anything is read', async () => {
		await expect(
			place({ plan: 'plan-x-gc-2', why: WHY }, ['training:teachers:manage'])
		).rejects.toMatchObject({ status: 303, location: '/' });
		expect((await onFile()).placedPlanId).toBeNull();
	});
});

describe('?/place: a student without an edition keeps the current one', () => {
	it('on the waitlist, with the switch off', async () => {
		await setRequest({ status: 'waitlist', teacher: null, editionId: null, editionNumber: null });
		const result = await place({ plan: 'plan-s-gc-2', why: WHY });

		expect(result).toEqual({
			sheetDone:
				'Jo Rivera is placed at S-GC-2 Made-up lesson S-GC-2. The lesson plans before it are credited.'
		});
		expect(await onFile()).toMatchObject({
			editionId: 's-gc-v1',
			editionNumber: 1,
			placedPlanId: 'plan-s-gc-2',
			creditedPlanIds: ['plan-s-gc-1'],
			nextLessonPlanId: 'plan-s-gc-2',
			revision: 1
		});
	});

	it('in training on today’s reports, owed an edition: it is kept and no longer owed', async () => {
		await setRequest({ editionId: null, editionNumber: null, editionOwedAt: NOW });
		await place({ plan: 'plan-s-gc-2', why: WHY });
		expect(await onFile()).toMatchObject({
			editionId: 's-gc-v1',
			editionOwedAt: null,
			placedPlanId: 'plan-s-gc-2'
		});
	});

	it('refuses when the course has no published edition', async () => {
		await setRequest({ editionId: null, editionNumber: null });
		useCms([fakeEdition()]);
		const result = await place({ plan: 'plan-s-gc-2', why: WHY });
		expect(result).toEqual({
			status: 409,
			data: {
				sheetError:
					'Simple Ground Control has no published edition with a number on every grade point, so no one can be placed yet.'
			}
		});
		expect((await onFile()).editionId).toBeNull();
	});

	it('refuses when a point of the current edition’s scale has no number', async () => {
		await setRequest({ editionId: null, editionNumber: null });
		const scale = fakeScale({
			points: [fakeGradePoint(1), fakeGradePoint(2, { number: null }), fakeGradePoint(3)]
		});
		useCms([fakeEdition({ course: { code: 'S-GC' }, scale })]);
		const result = await place({ plan: 'plan-s-gc-2', why: WHY });
		expect(result).toMatchObject({ status: 409 });
		expect(await onFile()).toMatchObject({ editionId: null, placedPlanId: null });
	});
});

describe('?/place: stages it isn’t for', () => {
	it('refuses after Needs CATP, back in training', async () => {
		await setRequest({ gradesheetsEndedOn: '2026-11-20' });
		const result = await place({ plan: 'plan-x-gc-2', why: WHY });
		expect(result).toEqual({
			status: 409,
			data: { sheetError: 'They finish on training reports after Needs CATP.' }
		});
	});

	it('refuses at Rating Exam', async () => {
		await setRequest({ status: 'rating-exam' });
		const result = await place({ plan: 'plan-x-gc-2', why: WHY });
		expect(result).toEqual({
			status: 409,
			data: {
				sheetError: 'Place at a lesson plan is for a student on the waitlist or in training.'
			}
		});
	});

	it('refuses at Audit', async () => {
		await setRequest({ status: 'certification-update' });
		const result = await place({ plan: 'plan-x-gc-2', why: WHY });
		expect(result).toEqual({
			status: 409,
			data: { sheetError: 'This request is at Audit, so it can only be completed.' }
		});
	});

	it('refuses a closed request', async () => {
		await setRequest({ status: 'completed' });
		const result = await place({ plan: 'plan-x-gc-2', why: WHY });
		expect(result).toEqual({
			status: 404,
			data: { sheetError: 'That request is no longer open. Reload the page.' }
		});
		expect(trk.comments()).toEqual([]);
	});
});

/** The page as someone holding `roles` loads it. */
async function loadAs(roles: string[] = ['training:students:manage']): Promise<any> {
	return load({
		locals: { db, session: testSession(ADMIN, roles) },
		platform: { env: ENV },
		params: { cid: '1000100', key: 'TRK-1' }
	} as unknown as Parameters<typeof load>[0]);
}

/** The request's report page, where its lesson plans are, as `roles` loads it. */
async function reportAs(roles: string[] = ['training:students:manage']): Promise<any> {
	return loadReport({
		locals: { db, session: testSession(ADMIN, roles) },
		platform: { env: ENV },
		params: { cid: '1000100', key: 'TRK-1' }
	} as unknown as Parameters<typeof loadReport>[0]);
}

const X_GC = [
	{ id: 'plan-x-gc-1', code: 'X-GC-1', title: 'Made-up lesson X-GC-1' },
	{ id: 'plan-x-gc-2', code: 'X-GC-2', title: 'Made-up lesson X-GC-2' }
];

describe('the request page: Place and what placing shows', () => {
	it('offers Place with the kept edition’s lesson plans but the exam, and the request’s revision', async () => {
		await setRequest({ revision: 3 });
		const data = await loadAs();
		expect(data.place).toEqual({ choices: X_GC, revision: 3, placedCode: null });
		expect(data.placed).toBeNull();
	});

	it('gives /waitlist’s Change next lesson the kept edition’s lesson plans, and Training how far they are', async () => {
		await setRequest({ lessonPasses: { 'plan-x-gc-1': 'sheet-1' } });
		const data = await loadAs();
		expect(data.row.offers.changeNextLesson).toBe(true);
		expect(data.row.choices).toEqual(X_GC);
		expect(data.progress).toMatchObject({ passed: 1, of: 2 });
		expect(data.next).toEqual({ code: 'X-GC-2', title: 'Made-up lesson X-GC-2' });
	});

	it('gives /waitlist’s Change course on the waitlist, and no Next there', async () => {
		await setRequest({ status: 'waitlist', teacher: null, editionId: null, editionNumber: null });
		const data = await loadAs();
		expect(data.row.offers.changeCourse).toBe(true);
		expect(data.row.choices).toEqual([]);
		expect(data.next).toBeNull();
	});

	it('offers Place on the waitlist with the switch off, on the current edition', async () => {
		await setRequest({ status: 'waitlist', teacher: null, editionId: null, editionNumber: null });
		const data = await loadAs();
		expect(data.place.choices.map((plan: { code: string }) => plan.code)).toEqual([
			'S-GC-1',
			'S-GC-2'
		]);
	});

	it('offers no Place without a published edition with every grade point numbered', async () => {
		await setRequest({ editionId: null, editionNumber: null });
		useCms([fakeEdition()]);
		expect((await loadAs()).place).toBeNull();

		const scale = fakeScale({
			points: [fakeGradePoint(1), fakeGradePoint(2, { number: null }), fakeGradePoint(3)]
		});
		useCms([fakeEdition({ course: { code: 'S-GC' }, scale })]);
		expect((await loadAs()).place).toBeNull();
	});

	it('offers no Place at Rating Exam, after Needs CATP, or at Audit', async () => {
		for (const values of [
			{ status: 'rating-exam' as const },
			{ status: 'in-training' as const, gradesheetsEndedOn: '2026-11-20' },
			{ status: 'certification-update' as const, gradesheetsEndedOn: null }
		]) {
			await setRequest(values);
			expect((await loadAs()).place).toBeNull();
		}
	});

	it('shows the placing, with its reason to staff, and the plans it credited as credited', async () => {
		await place({ plan: 'plan-x-gc-2', why: WHY });
		const data = await loadAs();

		expect(data.placed).toEqual({ code: 'X-GC-2', at: NOW, reason: WHY });
		expect(data.place.revision).toBe(1);
		// Training's Passed and Next count the credit.
		expect(data.progress).toMatchObject({ passed: 1, of: 2 });
		expect(data.next).toEqual({ code: 'X-GC-2', title: 'Made-up lesson X-GC-2' });
		expect(
			(await reportAs()).plans.rows.map((row: { code: string; standing: string }) => [
				row.code,
				row.standing
			])
		).toEqual([
			['X-GC-1', 'credited'],
			['X-GC-2', 'not-started']
		]);
	});
});
