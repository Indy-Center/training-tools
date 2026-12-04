import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { enrollmentsTable } from '$lib/db/schema/enrollments';
import { rosterMembersTable } from '$lib/db/schema/roster';
import { teacherQualificationsTable, teachersTable } from '$lib/db/schema/teachers';
import type { Database } from '$lib/server/db';
import { testDb } from '$lib/server/test-db';
import { identityReads } from '$lib/server/teachers';
import { IDENTITY_ENV, identityBeside, usersWithInitials } from '$lib/testing/identity';
import { fakeBoard } from '$lib/testing/jira';
import { routeFetch } from '$lib/testing/fetch';
import { fakeVatusaRecords } from '$lib/testing/vatusa';
import { allowExaminer, CHOOSE_TEACHER, CONFIRM_APPROVAL, examinerChoices } from './allow-examiner';
import { clearAllowedExaminers } from './examiners';
import { readTrainingShares } from './training-share';

// Made-up people: the student, their teacher, and teachers who gave more or less.
const STUDENT = '1000001';
const TEACHER = '2000001';
const HEAVY = '2000002';
const LIGHT = '2000003';
const ON_LOA = '2000004';
const LEFT = '2000005';
const NOT_EVALUATOR = '2000006';
const ADMIN = { cid: '3000001', name: 'Sam Admin' };
const NOW = new Date('2026-11-20T12:00:00Z');

const ENV = {
	...IDENTITY_ENV,
	JIRA_BASE_URL: 'https://jira.test',
	JIRA_PROJECT_KEY: 'TRK',
	JIRA_USER_EMAIL: 'bot@example.com',
	JIRA_API_TOKEN: 'token',
	VATUSA_API_KEY: 'made-up-key'
} as unknown as Partial<Env>;

let db: Database;

/** The student's records: HEAVY gave 3 hours on GND, LIGHT 1, the teacher 1: HEAVY gave 60%. */
function vatusaRecords() {
	return fakeVatusaRecords({
		[STUDENT]: [
			{ id: 1, instructor_id: Number(HEAVY), position: 'XXX_GND', duration: '03:00:00' },
			{ id: 2, instructor_id: Number(LIGHT), position: 'XXX_GND', duration: '01:00:00' },
			{ id: 3, instructor_id: Number(TEACHER), position: 'XXX_GND', duration: '01:00:00' }
		]
	});
}

function stub(vatusa = vatusaRecords()) {
	const board = fakeBoard({ 'TRK-1': { status: 'Rating Exam', fields: {} } });
	vi.stubGlobal(
		'fetch',
		identityBeside(routeFetch(board, vatusa), {
			users: usersWithInitials({
				[TEACHER]: 'QX',
				[HEAVY]: 'QH',
				[LIGHT]: 'QL',
				[ON_LOA]: 'QO',
				[LEFT]: 'QG',
				[NOT_EVALUATOR]: 'QN'
			})
		}).fetch
	);
	return { board, vatusa };
}

const enrollment = async () =>
	(await db.query.enrollmentsTable.findFirst({ where: eq(enrollmentsTable.id, 'exam') }))!;

beforeEach(async () => {
	db = testDb();
	vi.spyOn(console, 'warn').mockImplementation(() => {});
	vi.spyOn(console, 'error').mockImplementation(() => {});
	// Migration 0010 seeds the real teacher roster; start from ours instead.
	await db.delete(teachersTable);
	await db.delete(teacherQualificationsTable);
	const people = [TEACHER, HEAVY, LIGHT, ON_LOA, LEFT, NOT_EVALUATOR];
	await db
		.insert(teachersTable)
		.values([
			...people.map((cid) => ({ cid, roles: ['INS' as const] })).filter((t) => t.cid !== ON_LOA),
			{ cid: ON_LOA, roles: ['INS' as const], status: 'loa' as const }
		]);
	await db
		.update(teachersTable)
		.set({ removedAt: new Date('2026-09-01T00:00:00Z') })
		.where(eq(teachersTable.cid, LEFT));
	await db.insert(teacherQualificationsTable).values(
		people.map((cid) => ({
			id: `q-${cid}`,
			cid,
			code: 'S-GC' as const,
			level: cid === NOT_EVALUATOR ? ('teacher' as const) : ('evaluator' as const),
			basis: 'manual' as const
		}))
	);
	await db.insert(rosterMembersTable).values(
		[STUDENT, ...people].map((cid) => ({
			cid,
			firstName: 'Jo',
			lastName: cid,
			rating: 4,
			ratingShort: 'S3',
			membership: 'home' as const,
			facility: 'ZID',
			data: {} as never
		}))
	);
	await db.insert(enrollmentsTable).values({
		id: 'exam',
		cid: STUDENT,
		course: 'S-GC',
		status: 'rating-exam',
		submittedName: 'Jo Rivera',
		jiraIssueKey: 'TRK-1',
		teacher: 'QX'
	});
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

const reads = () => identityReads(ENV);

describe('examinerChoices', () => {
	it('offers the active teachers who evaluate the course and are refused now, not the student', async () => {
		stub();
		const { shares } = await readTrainingShares(db, ENV, await enrollment());

		const choices = await examinerChoices(db, reads(), await enrollment(), shares);

		// HEAVY is over 40%. Nobody else is refused; the assigned teacher gave 20%.
		expect(choices.map((choice) => choice.cid)).toEqual([HEAVY]);
	});

	it('offers the assigned teacher where the shares can’t be told', async () => {
		const vatusa = vatusaRecords();
		vatusa.answer('list', 500);
		stub(vatusa);
		const { shares } = await readTrainingShares(db, ENV, await enrollment());

		const choices = await examinerChoices(db, reads(), await enrollment(), shares);

		expect(choices.map((choice) => choice.cid)).toEqual([TEACHER]);
	});

	it('leaves out a teacher already allowed', async () => {
		stub();
		await db
			.update(enrollmentsTable)
			.set({ allowedExaminers: [{ cid: HEAVY, by: ADMIN.cid, at: NOW.getTime() }] })
			.where(eq(enrollmentsTable.id, 'exam'));
		const { shares } = await readTrainingShares(db, ENV, await enrollment());

		expect(await examinerChoices(db, reads(), await enrollment(), shares)).toEqual([]);
	});
});

describe('allowExaminer', () => {
	const allow = async (teacherCid: string, confirmed = true) =>
		allowExaminer(ENV, db, reads(), await enrollment(), {
			teacherCid,
			confirmed,
			by: ADMIN,
			now: NOW
		});

	it('keeps who and when, and notes the card', async () => {
		const { board } = stub();

		const result = await allow(HEAVY);

		expect(result).toEqual({ ok: true, teacher: `Jo ${HEAVY}` });
		expect((await enrollment()).allowedExaminers).toEqual([
			{ cid: HEAVY, by: ADMIN.cid, at: NOW.getTime() }
		]);
		expect(board.comments('TRK-1')).toEqual([
			`Jo ${HEAVY} allowed to examine by Sam Admin, who confirmed the Deputy Director Training Services approved it. (through training.flyindycenter.com)`
		]);
		// Not posted again, nobody messaged, the card not moved.
		expect(board.writes('TRK-1')).toEqual([]);
		expect(board.moves()).toEqual([]);
	});

	it('allows several, one at a time', async () => {
		// Two teachers each gave 3 of 7 hours: 43% apiece.
		stub(
			fakeVatusaRecords({
				[STUDENT]: [
					{ id: 1, instructor_id: Number(HEAVY), position: 'XXX_GND', duration: '03:00:00' },
					{ id: 2, instructor_id: Number(LIGHT), position: 'XXX_GND', duration: '03:00:00' },
					{ id: 3, instructor_id: Number(TEACHER), position: 'XXX_GND', duration: '01:00:00' }
				]
			})
		);

		expect(await allow(HEAVY)).toMatchObject({ ok: true });
		expect(await allow(LIGHT)).toMatchObject({ ok: true });
		expect(await allow(LIGHT)).toEqual({
			ok: false,
			status: 409,
			message: "Jo Rivera's examiner was just allowed by someone else."
		});
		expect((await enrollment()).allowedExaminers?.map((a) => a.cid)).toEqual([HEAVY, LIGHT]);
	});

	it('asks for a teacher first, then the confirmation, writing nothing', async () => {
		const { board } = stub();

		expect(await allow('', false)).toEqual({ ok: false, status: 400, message: CHOOSE_TEACHER });
		expect(await allow(HEAVY, false)).toEqual({
			ok: false,
			status: 400,
			message: CONFIRM_APPROVAL
		});
		expect((await enrollment()).allowedExaminers).toBeNull();
		expect(board.comments('TRK-1')).toEqual([]);
	});

	it.each([
		['the student', STUDENT],
		['a teacher who is not refused', LIGHT],
		['a teacher on leave', ON_LOA],
		['one who left the roster', LEFT],
		['one who does not evaluate the course', NOT_EVALUATOR],
		['nobody on the roster', '2999999']
	])('refuses %s as not one to choose', async (_, cid) => {
		stub();

		expect(await allow(cid)).toEqual({ ok: false, status: 400, message: CHOOSE_TEACHER });
		expect((await enrollment()).allowedExaminers).toBeNull();
	});

	it('is refused once the card has left Rating Exam', async () => {
		stub();
		const row = await enrollment();
		await db
			.update(enrollmentsTable)
			.set({ status: 'in-training' })
			.where(eq(enrollmentsTable.id, 'exam'));

		const result = await allowExaminer(ENV, db, reads(), row, {
			teacherCid: HEAVY,
			confirmed: true,
			by: ADMIN,
			now: NOW
		});

		expect(result).toMatchObject({ ok: false, status: 409 });
		expect((await enrollment()).allowedExaminers).toBeNull();
	});

	it('still notes nothing when Jira is not configured, and keeps the allowance', async () => {
		stub();

		const result = await allowExaminer(
			{ ...IDENTITY_ENV, VATUSA_API_KEY: 'made-up-key' } as unknown as Partial<Env>,
			db,
			reads(),
			await enrollment(),
			{ teacherCid: HEAVY, confirmed: true, by: ADMIN, now: NOW }
		);

		expect(result).toMatchObject({ ok: true });
		expect((await enrollment()).allowedExaminers).toHaveLength(1);
	});
});

describe('clearAllowedExaminers', () => {
	it('empties the allowances of one request only', async () => {
		const allowed = [{ cid: HEAVY, by: ADMIN.cid, at: NOW.getTime() }];
		await db.update(enrollmentsTable).set({ allowedExaminers: allowed });
		await db.insert(enrollmentsTable).values({
			id: 'other',
			cid: LIGHT,
			course: 'S-GC',
			status: 'rating-exam',
			submittedName: 'Al',
			allowedExaminers: allowed
		});

		await clearAllowedExaminers(db, 'exam');

		expect((await enrollment()).allowedExaminers).toBeNull();
		const other = await db.query.enrollmentsTable.findFirst({
			where: eq(enrollmentsTable.id, 'other')
		});
		expect(other?.allowedExaminers).toEqual(allowed);
	});
});
