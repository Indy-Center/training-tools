import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import type { Database } from '$lib/server/db';
import { testDb } from '$lib/server/test-db';
import { actingAs } from '$lib/server/activity';
import { loggedRequestEvents } from '$lib/testing/activity';
import { enrollmentsTable, type InsertEnrollment } from '$lib/db/schema/enrollments';
import { teachersTable } from '$lib/db/schema/teachers';
import { RE_INSTRUCTOR_FIELD, TEACHER_FIELD, type JiraStatusIssue } from '$lib/server/jira/status';
import { JIRA_FIELDS } from '$lib/server/jira/fields';
import { identityReads } from '$lib/server/teachers/initials';
import { fakeIdentity, IDENTITY_ENV, usersWithInitials } from '$lib/testing/identity';
import { holdTeacherCid } from './held-cids';
import { applyIssueMove, dateCardMove, sweepWindowMinutes } from './status-sync';

const NOW = new Date('2026-09-23T12:00:00Z');

describe('applyIssueMove and status_since', () => {
	const ENTERED = new Date('2026-09-01T00:00:00Z');
	const SEEN = new Date('2026-09-22T10:00:00Z');
	let db: Database;

	beforeEach(async () => {
		db = testDb();
		await db.insert(enrollmentsTable).values({
			id: 'e1',
			cid: '1000001',
			course: 'S-LC',
			status: 'waitlist',
			submittedName: 'Jo Rivera',
			jiraIssueKey: 'TRK-1',
			statusSince: ENTERED
		});
	});

	const issue = (status: string, teacher: string | null = null): JiraStatusIssue => ({
		key: 'TRK-1',
		fields: { status: { name: status }, [TEACHER_FIELD]: teacher ? { value: teacher } : null }
	});
	const since = async () =>
		(await db.query.enrollmentsTable.findFirst({ where: eq(enrollmentsTable.id, 'e1') }))!
			.statusSince;

	it('sets it to observedAt on a move', async () => {
		const { outcome } = await applyIssueMove(db, issue('In Training', 'AB'), SEEN, NOW);
		expect(outcome).toBe('updated');
		expect(await since()).toEqual(SEEN);
	});

	it('logs what the card came to hold: the stage and the teacher, under nobody when Jira changed it', async () => {
		await applyIssueMove(db, issue('In Training', 'AB'), SEEN, NOW);
		// The same card again changes nothing, and logs nothing.
		await applyIssueMove(db, issue('In Training', 'AB'), SEEN, NOW);

		expect(await loggedRequestEvents(db)).toMatchObject([
			{
				cid: '1000001',
				event: 'request.status',
				actor: null,
				detail: { course: 'S-LC', from: 'waitlist', to: 'in-training' }
			},
			{ event: 'request.teacher', actor: null, detail: { course: 'S-LC', from: null, to: 'AB' } }
		]);
	});

	it('logs it under the member whose request is being served', async () => {
		actingAs(db, '1000009');
		await applyIssueMove(db, issue('Rating Exam'), SEEN, NOW);

		expect(await loggedRequestEvents(db)).toMatchObject([
			{ event: 'request.status', actor: '1000009', detail: { to: 'rating-exam' } }
		]);
	});

	it('sets it to now when the move has no observedAt', async () => {
		await applyIssueMove(db, issue('In Training', 'AB'), null, NOW);
		expect(await since()).toEqual(NOW);
	});

	it('leaves it when only the teacher changes', async () => {
		const { outcome } = await applyIssueMove(db, issue('Waitlist', 'AB'), SEEN, NOW);
		expect(outcome).toBe('updated');
		expect(await since()).toEqual(ENTERED);
	});

	it('leaves it when the delivery is stale', async () => {
		await applyIssueMove(db, issue('In Training', 'AB'), SEEN, NOW);
		const older = new Date('2026-09-21T00:00:00Z');
		const { outcome } = await applyIssueMove(db, issue('Rating Exam', 'AB'), older, NOW);
		expect(outcome).toBe('stale');
		expect(await since()).toEqual(SEEN);
	});
});

describe('applyIssueMove and RE Failed', () => {
	let db: Database;

	beforeEach(async () => {
		db = testDb();
		await db.insert(enrollmentsTable).values({
			id: 'e1',
			cid: '1000001',
			course: 'S-LC',
			status: 'rating-exam',
			submittedName: 'Jo Rivera',
			teacher: 'AB',
			jiraIssueKey: 'TRK-1'
		});
	});

	const issue = (status: string, failed: string | null): JiraStatusIssue => ({
		key: 'TRK-1',
		fields: {
			status: { name: status },
			[TEACHER_FIELD]: { value: 'AB' },
			[JIRA_FIELDS.reFailed]: failed
		}
	});
	const reFailedOn = async () =>
		(await db.query.enrollmentsTable.findFirst({ where: eq(enrollmentsTable.id, 'e1') }))!
			.reFailedOn;

	it('keeps the card’s RE Failed day on the row, and follows the card', async () => {
		await applyIssueMove(db, issue('Needs CATP', '2026-09-22'), null, NOW);
		expect(await reFailedOn()).toBe('2026-09-22');

		const { outcome } = await applyIssueMove(db, issue('Needs CATP', '2026-09-23'), null, NOW);
		expect(outcome).toBe('updated');
		expect(await reFailedOn()).toBe('2026-09-23');
	});

	it('is null while the card has none', async () => {
		await applyIssueMove(db, issue('Needs CATP', null), null, NOW);
		expect(await reFailedOn()).toBeNull();
	});
});

describe('applyIssueMove and ctrs_notice', () => {
	const SEEN = new Date('2026-09-22T10:00:00Z');
	let db: Database;

	beforeEach(async () => {
		db = testDb();
		await db.insert(enrollmentsTable).values({
			id: 'e1',
			cid: '1000001',
			course: 'S-GC',
			status: 'rating-exam',
			submittedName: 'Jo Rivera',
			jiraIssueKey: 'TRK-1',
			teacher: 'AB',
			ctrsNotice: '501'
		});
	});

	const issue = (status: string, teacher: string | null = 'AB'): JiraStatusIssue => ({
		key: 'TRK-1',
		fields: { status: { name: status }, [TEACHER_FIELD]: teacher ? { value: teacher } : null }
	});
	const notice = async () =>
		(await db.query.enrollmentsTable.findFirst({ where: eq(enrollmentsTable.id, 'e1') }))!
			.ctrsNotice;

	it('clears it on a move', async () => {
		await applyIssueMove(db, issue('Needs CATP'), SEEN, NOW);
		expect(await notice()).toBeNull();
	});

	it('keeps it when only the teacher changes', async () => {
		const { outcome } = await applyIssueMove(db, issue('Rating Exam', 'CD'), SEEN, NOW);
		expect(outcome).toBe('updated');
		expect(await notice()).toBe('501');
	});

	it('keeps it when the delivery is stale', async () => {
		await applyIssueMove(db, issue('Rating Exam', 'CD'), SEEN, NOW);
		const older = new Date('2026-09-21T00:00:00Z');
		const { outcome } = await applyIssueMove(db, issue('Needs CATP'), older, NOW);
		expect(outcome).toBe('stale');
		expect(await notice()).toBe('501');
	});
});

describe('applyIssueMove reports a move once', () => {
	const SEEN = new Date('2026-09-22T10:00:00Z');
	const LATER = new Date('2026-09-22T10:00:05Z');
	let db: Database;

	beforeEach(async () => {
		db = testDb();
		await db.insert(enrollmentsTable).values({
			id: 'e1',
			cid: '1000001',
			course: 'S-GC',
			status: 'rating-exam',
			submittedName: 'Jo Rivera',
			jiraIssueKey: 'TRK-1',
			teacher: 'AB'
		});
	});

	const atCatp: JiraStatusIssue = {
		key: 'TRK-1',
		fields: { status: { name: 'Needs CATP' }, [TEACHER_FIELD]: { value: 'AB' } }
	};

	// The webhook and the sweep both describe the same move; only the first
	// says it moved, so the exam count goes up once.
	it('says it moved on the write that moved it, and not on a second read of it', async () => {
		expect((await applyIssueMove(db, atCatp, SEEN, NOW)).moved).toEqual({
			from: 'rating-exam',
			to: 'needs-catp'
		});
		expect((await applyIssueMove(db, atCatp, SEEN, NOW)).moved).toBeNull();
		expect((await applyIssueMove(db, atCatp, LATER, NOW)).moved).toBeNull();
	});
});

describe('applyIssueMove with a request at Audit and a newer one', () => {
	const SEEN = new Date('2026-09-22T10:00:00Z');
	let db: Database;

	beforeEach(async () => {
		db = testDb();
		await db.insert(enrollmentsTable).values([
			{
				id: 'e1',
				cid: '1000001',
				course: 'S-GC',
				status: 'certification-update',
				submittedName: 'Jo Rivera',
				jiraIssueKey: 'TRK-1',
				createdAt: new Date('2026-08-01T00:00:00Z')
			},
			{
				id: 'e2',
				cid: '1000001',
				course: 'S-LC',
				status: 'waitlist',
				submittedName: 'Jo Rivera',
				jiraIssueKey: 'TRK-2',
				createdAt: new Date('2026-09-01T00:00:00Z')
			}
		]);
	});

	const statusOf = async (id: string) =>
		(await db.query.enrollmentsTable.findFirst({ where: eq(enrollmentsTable.id, id) }))!.status;

	it('reads the audited card back to Completed and leaves the newer as it was', async () => {
		const done: JiraStatusIssue = {
			key: 'TRK-1',
			fields: { status: { name: 'Completed' }, [TEACHER_FIELD]: null }
		};

		expect((await applyIssueMove(db, done, SEEN, NOW)).moved).toEqual({
			from: 'certification-update',
			to: 'completed'
		});
		expect(await statusOf('e1')).toBe('completed');
		expect(await statusOf('e2')).toBe('waitlist');
	});
});

describe('applyIssueMove and the CID held behind a name on the card', () => {
	const SEEN = new Date('2026-09-22T10:00:00Z');
	// Three on the teacher roster, the first the longest, and one who has left.
	const KIT = '1000011';
	const LEE = '1000012';
	const MAX = '1000013';
	const GONE = '1000014';
	let db: Database;
	let identity: ReturnType<typeof fakeIdentity>;

	/** Identity answering with these pairs; a CID given a number fails with it. */
	function pairs(initials: Record<string, string | null | number>) {
		const failing = Object.entries(initials).filter(([, pair]) => typeof pair === 'number');
		const known = Object.entries(initials).filter(([, pair]) => typeof pair !== 'number');
		identity = fakeIdentity({
			users: {
				...usersWithInitials(Object.fromEntries(known) as Record<string, string | null>),
				...(Object.fromEntries(failing) as Record<string, number>)
			}
		});
		vi.stubGlobal('fetch', identity.fetch);
	}

	beforeEach(async () => {
		db = testDb();
		vi.spyOn(console, 'error').mockImplementation(() => {});
		await db.insert(teachersTable).values([
			{ cid: KIT, roles: ['INS'], joinedAt: new Date('2020-01-01T00:00:00Z') },
			{ cid: LEE, roles: ['MTR'], joinedAt: new Date('2021-01-01T00:00:00Z') },
			{ cid: MAX, roles: ['MTR'], joinedAt: new Date('2022-01-01T00:00:00Z') },
			{
				cid: GONE,
				roles: ['MTR'],
				joinedAt: new Date('2019-01-01T00:00:00Z'),
				removedAt: new Date('2026-01-01T00:00:00Z')
			}
		]);
		pairs({ [KIT]: 'KT', [LEE]: 'LE', [MAX]: 'MX', [GONE]: 'GN' });
	});

	afterEach(() => {
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	async function request(values: Partial<InsertEnrollment> = {}) {
		await db.insert(enrollmentsTable).values({
			id: 'e1',
			cid: '1000001',
			course: 'S-GC',
			status: 'rating-exam',
			submittedName: 'Jo Rivera',
			jiraIssueKey: 'TRK-1',
			...values
		});
	}

	const card = (teacher: string | null, examiner: string | null = null): JiraStatusIssue => ({
		key: 'TRK-1',
		fields: {
			status: { name: 'Rating Exam' },
			[TEACHER_FIELD]: teacher ? { value: teacher } : null,
			[RE_INSTRUCTOR_FIELD]: examiner ? { value: examiner } : null
		}
	});
	const read = (issue: JiraStatusIssue) =>
		applyIssueMove(db, issue, SEEN, NOW, identityReads(IDENTITY_ENV));
	const held = async () => {
		const row = (await db.query.enrollmentsTable.findFirst({
			where: eq(enrollmentsTable.id, 'e1')
		}))!;
		return {
			teacher: row.teacher,
			teacherCid: row.teacherCid,
			reInstructor: row.reInstructor,
			reInstructorCid: row.reInstructorCid
		};
	};

	it('stores the CID of the one active teacher who holds a hand-typed pair', async () => {
		await request();

		const { outcome } = await read(card('KT', 'le'));

		expect(outcome).toBe('updated');
		expect(await held()).toEqual({
			teacher: 'KT',
			teacherCid: KIT,
			reInstructor: 'le',
			reInstructorCid: LEE
		});
	});

	it('resolves a name our row already had, on a request from before the CIDs were kept', async () => {
		await request({ teacher: 'KT', reInstructor: 'LE' });

		const { outcome } = await read(card('KT', 'LE'));

		expect(outcome).toBe('updated');
		expect(await held()).toMatchObject({ teacherCid: KIT, reInstructorCid: LEE });
	});

	it('leaves it empty for a pair two active teachers hold', async () => {
		pairs({ [KIT]: 'KT', [LEE]: 'KT', [MAX]: 'MX' });
		await request();

		await read(card('KT', 'KT'));

		expect(await held()).toEqual({
			teacher: 'KT',
			teacherCid: null,
			reInstructor: 'KT',
			reInstructorCid: null
		});
	});

	it('leaves it empty for a pair nobody holds, and for a former teacher’s', async () => {
		await request();

		await read(card('ZZ', 'GN'));

		expect(await held()).toMatchObject({ teacherCid: null, reInstructorCid: null });
	});

	it('resolves a value that is an active teacher’s CID to that teacher, and a former teacher’s to nobody', async () => {
		await request();

		await read(card(LEE, GONE));

		expect(await held()).toMatchObject({ teacherCid: LEE, reInstructorCid: null });
	});

	it('resolves the newer holder of a shared pair when the card names them by CID', async () => {
		pairs({ [KIT]: 'KT', [LEE]: 'KT', [MAX]: 'MX' });
		await request();

		await read(card(null, LEE));

		expect(await held()).toMatchObject({ reInstructorCid: LEE });
	});

	it('clears the held CID when the card’s field is empty', async () => {
		await request({ teacher: 'KT', teacherCid: KIT, reInstructor: 'LE', reInstructorCid: LEE });

		const { outcome } = await read(card(null, null));

		expect(outcome).toBe('updated');
		expect(await held()).toEqual({
			teacher: null,
			teacherCid: null,
			reInstructor: null,
			reInstructorCid: null
		});
	});

	it('lets the held CID go when the card names another value, and resolves that one', async () => {
		await request({ teacher: 'KT', teacherCid: KIT, reInstructor: 'LE', reInstructorCid: LEE });

		await read(card('MX', 'ZZ'));

		expect(await held()).toEqual({
			teacher: 'MX',
			teacherCid: MAX,
			reInstructor: 'ZZ',
			reInstructorCid: null
		});
	});

	it('keeps the held CID while the card’s value is unchanged, whatever its holder’s pair is now, asking identity nothing', async () => {
		// Lee wrote "LE" on the card, then changed pair; Kit took "LE" since.
		pairs({ [KIT]: 'LE', [LEE]: 'QQ', [MAX]: 'MX' });
		await request({ teacher: 'LE', teacherCid: LEE, reInstructor: 'MX', reInstructorCid: MAX });

		const { outcome } = await read(card('LE', 'MX'));

		expect(outcome).toBe('unchanged');
		expect(await held()).toMatchObject({ teacherCid: LEE, reInstructorCid: MAX });
		expect(identity.requests).toEqual([]);
	});

	it('keeps the CID the app held before its own write is read back: the card names its holder', async () => {
		// Assign and claim hold the CID as soon as Jira takes the field; our row
		// still has the old name, or none, when the card is read back.
		await request({ teacher: 'KT', teacherCid: LEE, reInstructor: null, reInstructorCid: MAX });

		await read(card('LE', 'MX'));

		expect(await held()).toEqual({
			teacher: 'LE',
			teacherCid: LEE,
			reInstructor: 'MX',
			reInstructorCid: MAX
		});
	});

	it('keeps the CID the app held when the card names its holder by CID', async () => {
		// Lee is the newer holder of Kit's pair, so the board names Lee by CID.
		pairs({ [KIT]: 'KT', [LEE]: 'KT', [MAX]: 'MX' });
		await request({ teacher: 'MX', teacherCid: LEE });

		await read(card(LEE));

		expect(await held()).toMatchObject({ teacher: LEE, teacherCid: LEE });
	});

	it('lets the newer holder’s CID go when the card comes to name the shared pair: the older teacher’s, by initials', async () => {
		pairs({ [KIT]: 'KT', [LEE]: 'KT', [MAX]: 'MX' });
		await request({ reInstructor: LEE, reInstructorCid: LEE });

		await read(card(null, 'KT'));

		expect(await held()).toMatchObject({ reInstructor: 'KT', reInstructorCid: null });
	});

	it('resolves no pair while identity can’t be asked about a teacher, but still a CID', async () => {
		pairs({ [KIT]: 'KT', [LEE]: 'LE', [MAX]: 500 });
		await request();

		await read(card('KT', LEE));

		expect(await held()).toMatchObject({ teacherCid: null, reInstructorCid: LEE });
	});

	it('lets a held CID go when the card’s new value can’t be checked against identity', async () => {
		pairs({ [KIT]: 'KT', [LEE]: 'LE', [MAX]: 500 });
		await request({ teacher: 'KT', teacherCid: KIT, reInstructor: 'LE', reInstructorCid: LEE });

		await read(card('LE', 'LE'));

		expect(await held()).toMatchObject({ teacherCid: null, reInstructorCid: LEE });
	});

	it('holds nothing by pair when read with no reads of identity', async () => {
		await request({ teacher: 'KT', teacherCid: KIT });

		await applyIssueMove(db, card('LE', LEE), SEEN, NOW);

		expect(await held()).toMatchObject({ teacherCid: null, reInstructorCid: null });
	});

	it('does not write over a CID held since the row was read', async () => {
		await request({ teacher: 'KT', teacherCid: KIT });
		// A change of teacher holds Lee's CID between this read's look at the row
		// and its write; the card it was given still names Kit.
		const reads = identityReads(IDENTITY_ENV);
		const racing: typeof reads = {
			async lookUp(cids) {
				await holdTeacherCid(db, 'e1', LEE);
				return reads.lookUp(cids);
			}
		};

		await applyIssueMove(db, card('KT', 'ZZ'), SEEN, NOW, racing);

		expect(await held()).toMatchObject({ teacherCid: LEE, reInstructor: 'ZZ' });
	});
});

describe('dateCardMove', () => {
	const env = {
		JIRA_BASE_URL: 'https://jira.test',
		JIRA_PROJECT_KEY: 'TRK',
		JIRA_USER_EMAIL: 'bot@example.com',
		JIRA_API_TOKEN: 'token'
	} as unknown as Partial<Env>;

	function stubJira(status = 204) {
		const fetch = vi.fn(async (_url: string, _init?: RequestInit) =>
			status < 300 ? new Response(null, { status }) : new Response('Bad', { status })
		);
		vi.stubGlobal('fetch', fetch);
		return fetch;
	}

	afterEach(() => {
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	const failed: JiraStatusIssue = {
		key: 'TRK-9001',
		fields: {
			status: { name: 'Needs CATP' },
			customfield_10324: '2026-09-15',
			customfield_10325: 2
		}
	};

	it('sends a failed exam’s fields in one write', async () => {
		vi.spyOn(console, 'log').mockImplementation(() => {});
		const fetch = stubJira();

		await dateCardMove(env, failed, { from: 'rating-exam', to: 'needs-catp' }, NOW);

		expect(fetch).toHaveBeenCalledTimes(1);
		const [url, init] = fetch.mock.calls[0];
		expect(url).toBe('https://jira.test/rest/api/3/issue/TRK-9001');
		expect(init?.method).toBe('PUT');
		expect(JSON.parse(String(init?.body))).toEqual({
			fields: { customfield_10324: '2026-09-23', customfield_10325: 3 }
		});
	});

	it('writes nothing when the card has not moved', async () => {
		const fetch = stubJira();
		await dateCardMove(env, failed, null, NOW);
		expect(fetch).not.toHaveBeenCalled();
	});

	// The move is consumed: a second try could count the exam twice.
	it('logs a failed write and does not retry it', async () => {
		const error = vi.spyOn(console, 'error').mockImplementation(() => {});
		const fetch = stubJira(500);

		await dateCardMove(env, failed, { from: 'rating-exam', to: 'needs-catp' }, NOW);

		expect(fetch).toHaveBeenCalledTimes(1);
		expect(error).toHaveBeenCalledWith(
			'[training-tools] could not date card',
			expect.stringContaining('TRK-9001'),
			expect.anything()
		);
	});
});

describe('sweepWindowMinutes', () => {
	it('reads everything when there is no cursor yet', () => {
		expect(sweepWindowMinutes(null, NOW)).toBeNull();
	});

	it('covers the time since the cursor, plus an overlap', () => {
		expect(sweepWindowMinutes(new Date('2026-09-23T11:45:00Z'), NOW)).toBe(20);
	});

	it('rounds a part-minute up rather than dropping it', () => {
		expect(sweepWindowMinutes(new Date('2026-09-23T11:44:30Z'), NOW)).toBe(21);
	});

	// After an outage the window simply grows; nothing is skipped.
	it('stretches to cover missed runs', () => {
		expect(sweepWindowMinutes(new Date('2026-09-22T12:00:00Z'), NOW)).toBe(24 * 60 + 5);
	});

	it('never asks for a negative window if clocks disagree', () => {
		expect(sweepWindowMinutes(new Date('2026-09-23T12:10:00Z'), NOW)).toBe(5);
	});
});
