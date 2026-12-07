import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import type { Database } from '$lib/server/db';
import { testDb } from '$lib/server/test-db';
import { enrollmentsTable, type InsertEnrollment } from '$lib/db/schema/enrollments';
import { rosterMembersTable } from '$lib/db/schema/roster';
import { teachersTable } from '$lib/db/schema/teachers';
import { JIRA_FIELDS } from '$lib/server/jira/fields';
import { RE_INSTRUCTOR_FIELD } from '$lib/server/jira/status';
import type { VatusaRosterMember } from '$lib/types/vatusa';
import { IDENTITY_ENV, identityBeside, usersWithInitials, type Reply } from '$lib/testing/identity';
import { routeFetch } from '$lib/testing/fetch';
import { fakeBoard, JIRA_ENV, type BoardCard } from '$lib/testing/jira';
import { fakeLarry } from '$lib/testing/larry';
import { fakeVatusaRecords } from '$lib/testing/vatusa';
import { CMS_ENV, fakeCms } from '$lib/testing/cms';
import { seedGradesheet } from '$lib/testing/seed';
import { gradesheetLink } from '$lib/gradesheet-ctrs';
import { InitialsUnavailable } from '$lib/server/teachers';
import { checkCtrsRecords } from './ctrs-read-back';
import { readSavedShares, saveShares } from './training-share';

const NOW = new Date('2026-10-28T12:00:00Z');
const SINCE = new Date('2026-10-20T16:00:00Z');

let db: Database;

/** Identity's answers by CID: the two teachers' initials. */
let users: { [cid: string]: Reply };

/** TRK's cards, as `addCard` seeds them. */
let cards: { [key: string]: BoardCard };

beforeEach(async () => {
	db = testDb();
	cards = {};
	vi.spyOn(console, 'log').mockImplementation(() => {});
	vi.spyOn(console, 'warn').mockImplementation(() => {});
	vi.spyOn(console, 'error').mockImplementation(() => {});
	await db.insert(teachersTable).values([
		{ cid: '1000800', roles: ['MTR'] },
		{ cid: '1000900', roles: ['INS'] }
	]);
	users = usersWithInitials({ '1000800': 'AB', '1000900': 'CD' });
	await db.insert(rosterMembersTable).values({
		cid: '1000900',
		firstName: 'Casey',
		lastName: 'Dunn',
		rating: 8,
		ratingShort: 'I1',
		membership: 'home',
		facility: 'ZID',
		data: {} as VatusaRosterMember
	});
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

/** TRK's name for each status a row here is at. */
const TRK_STATUS: { [status: string]: string } = {
	'rating-exam': 'Rating Exam',
	'in-training': 'In Training',
	completed: 'Completed'
};

async function addCard(overrides: Partial<InsertEnrollment> & { id: string; cid: string }) {
	const key = overrides.jiraIssueKey === undefined ? `TRK-${overrides.id}` : overrides.jiraIssueKey;
	if (key) {
		cards[key] = {
			status: TRK_STATUS[overrides.status ?? 'rating-exam'],
			updated: NOW.toISOString()
		};
	}
	await db.insert(enrollmentsTable).values({
		course: 'A-LC',
		status: 'rating-exam',
		submittedName: 'Jo Rivera',
		teacher: 'AB',
		statusSince: SINCE,
		jiraIssueKey: `TRK-${overrides.id}`,
		...overrides
	});
}

const row = async (id: string) =>
	(await db.query.enrollmentsTable.findFirst({ where: eq(enrollmentsTable.id, id) }))!;

type Record = {
	id: number;
	instructor_id: number | null;
	session_date: string;
	position: string;
	ots_status: number;
	notes?: string | null;
};

const pass = (overrides: Partial<Record> = {}): Record => ({
	id: 501,
	instructor_id: 1000900,
	session_date: '2026-10-25 19:00:00',
	position: 'XXX_TWR',
	ots_status: 1,
	...overrides
});

/**
 * VATUSA's records by student CID (`'down'` answers 500), and TRK holding each
 * card `addCard` made, at its row's status. `options` is what RE Instructor's
 * dropdown offers. Each call starts TRK afresh from the cards added.
 */
function fakeServices(
	records: { [cid: string]: Record[] | 'down' },
	{ options = ['AB', 'CD', 'VATUSA'] }: { options?: string[] } = {}
) {
	const trk = fakeBoard(cards, {
		transitions: [
			{ id: '41', name: 'Pass', to: { id: '4', name: 'Audit' } },
			{ id: '42', name: 'Fail', to: { id: '5', name: 'Needs CATP' } },
			{ id: '43', name: 'Training complete', to: { id: '3', name: 'Rating Exam' } }
		],
		options: { [RE_INSTRUCTOR_FIELD]: options }
	});
	const ctrs = fakeVatusaRecords(
		Object.fromEntries(Object.entries(records).filter(([, found]) => found !== 'down')) as {
			[cid: string]: Record[];
		}
	);
	for (const [cid, found] of Object.entries(records)) {
		if (found === 'down') ctrs.answer('list', 500, cid);
	}
	vi.stubGlobal('fetch', identityBeside(routeFetch(trk, ctrs, cms), { users }).fetch);
	return trk;
}

/** The CMS, serving X-GC's edition `x-gc-v1` (X-GC-1 and X-GC-2 to pass, then the exam). */
let cms: ReturnType<typeof fakeCms>;
beforeEach(() => {
	cms = fakeCms();
});

/** The env, with larry; `sent()` is each notice larry accepted. */
function fakeEnv({ refuse = false } = {}) {
	const larry = fakeLarry();
	if (refuse) larry.refuse('enqueue');
	const env = {
		VATUSA_API_KEY: 'made-up-key',
		...JIRA_ENV,
		...IDENTITY_ENV,
		...CMS_ENV,
		LARRY: larry.binding
	} as unknown as Partial<Env>;
	const sent = () => larry.notices() as { title: string; description: string }[];
	return { env, sent };
}

/** How many of the notices say the record could be for either of two courses. */
const unclear = (sent: { description: string }[]) =>
	sent.filter((notice) => notice.description.includes('more than one of their courses')).length;

describe('the ctrs records job, Rating Exam half', () => {
	it('moves a pass to Audit, dated from the session, and fills RE Instructor', async () => {
		await addCard({ id: '1', cid: '1000001' });
		const jira = fakeServices({ '1000001': [pass()] });
		const { env } = fakeEnv();

		const result = await checkCtrsRecords(db, env, NOW);

		expect(result.ratingExam).toEqual({ checked: 1, passed: 1, failed: 0, told: 0, errors: 0 });
		expect(jira.writes('TRK-1')).toContainEqual({ [RE_INSTRUCTOR_FIELD]: { id: '101' } });
		expect(jira.writes('TRK-1')).toContainEqual({ [JIRA_FIELDS.reCompleted]: '2026-10-25' });
		expect(jira.comments('TRK-1')).toContain(
			"Rating exam passed: CTRS record 501 of 2026-10-25, filed by Casey Dunn (1000900), found in VATUSA's records. RE Instructor set to CD. (through training.flyindycenter.com)"
		);
		expect((await row('1')).status).toBe('certification-update');
	});

	it('holds the CID of the instructor it fills RE Instructor with, once the card is read back', async () => {
		await addCard({ id: '1', cid: '1000001' });
		fakeServices({ '1000001': [pass()] });

		await checkCtrsRecords(db, fakeEnv().env, NOW);

		expect(await row('1')).toMatchObject({ reInstructor: 'CD', reInstructorCid: '1000900' });
	});

	it('holds nobody’s CID when it fills RE Instructor with the VATUSA option', async () => {
		await addCard({ id: '1', cid: '1000001', reInstructorCid: '1000800' });
		fakeServices({ '1000001': [pass()] }, { options: ['AB', 'VATUSA'] });

		await checkCtrsRecords(db, fakeEnv().env, NOW);

		expect(await row('1')).toMatchObject({ reInstructor: 'VATUSA', reInstructorCid: null });
	});

	it('moves a fail to Needs CATP and names a different examiner', async () => {
		await addCard({ id: '1', cid: '1000001', reInstructor: 'EF' });
		const jira = fakeServices({ '1000001': [pass({ ots_status: 2, instructor_id: 1000555 })] });
		const { env } = fakeEnv();

		const result = await checkCtrsRecords(db, env, NOW);

		expect(result.ratingExam).toMatchObject({ failed: 1, errors: 0 });
		expect(jira.comments('TRK-1')).toContain(
			"Rating exam not passed: CTRS record 501 of 2026-10-25, filed by 1000555, found in VATUSA's records. The card's examiner is EF. (through training.flyindycenter.com)"
		);
		expect(jira.writes('TRK-1')).not.toContainEqual(
			expect.objectContaining({ [RE_INSTRUCTOR_FIELD]: expect.anything() })
		);
		expect((await row('1')).status).toBe('needs-catp');
	});

	// The fail is dated from the session, not the day the record was found; the
	// move's own stamp then keeps it (`fieldsForMove()`).
	it('dates RE Failed from the session, before the move', async () => {
		await addCard({ id: '1', cid: '1000001', reInstructor: 'EF' });
		const jira = fakeServices({ '1000001': [pass({ ots_status: 2 })] });
		const { env } = fakeEnv();

		await checkCtrsRecords(db, env, NOW);

		const reFailed = jira.writes('TRK-1').filter((fields) => JIRA_FIELDS.reFailed in fields);
		expect(reFailed[0]).toEqual({ [JIRA_FIELDS.reFailed]: '2026-10-25' });
	});

	it('falls back to the VATUSA option when the dropdown lacks the instructor', async () => {
		await addCard({ id: '1', cid: '1000001' });
		const jira = fakeServices({ '1000001': [pass()] }, { options: ['AB', 'VATUSA'] });
		const { env } = fakeEnv();

		await checkCtrsRecords(db, env, NOW);

		expect(jira.writes('TRK-1')).toContainEqual({ [RE_INSTRUCTOR_FIELD]: { id: '101' } });
		expect(jira.comments('TRK-1')[0]).toEqual(
			"Rating exam passed: CTRS record 501 of 2026-10-25, filed by Casey Dunn (1000900), found in VATUSA's records. RE Instructor set to VATUSA. (through training.flyindycenter.com)"
		);
	});

	it('does not act, and counts an error, with neither the instructor nor VATUSA offered', async () => {
		await addCard({ id: '1', cid: '1000001' });
		const jira = fakeServices({ '1000001': [pass()] }, { options: ['AB'] });
		const { env } = fakeEnv();

		const result = await checkCtrsRecords(db, env, NOW);

		expect(result.ratingExam).toMatchObject({ passed: 0, errors: 1 });
		expect(jira.writes('TRK-1')).toEqual([]);
		expect((await row('1')).status).toBe('rating-exam');
	});

	it("tells the training admins once when the teacher filed it, and doesn't move the card", async () => {
		await addCard({ id: '1', cid: '1000001', teacher: 'CD' });
		const jira = fakeServices({ '1000001': [pass()] });
		const { env, sent } = fakeEnv();

		const first = await checkCtrsRecords(db, env, NOW);
		const second = await checkCtrsRecords(db, env, NOW);

		expect(first.ratingExam).toMatchObject({ told: 1, passed: 0 });
		expect(second.ratingExam).toMatchObject({ told: 0, passed: 0 });
		expect(sent()).toHaveLength(1);
		expect(sent()[0].description).toEqual(
			"Jo Rivera (1000001)'s Advanced Local Control (A-LC) has a CTRS record of October 25, 2026 giving a pass, filed by Casey Dunn, who is their teacher on the card. The card was not moved: the examiner can't be the student's teacher. Check the record on VATUSA, and move the card by hand if it stands."
		);
		expect((await row('1')).ctrsNotice).toBe('501');
		expect(jira.comments('TRK-1')).toEqual([]);
	});

	it('tells again next run when Larry refused the notice', async () => {
		await addCard({ id: '1', cid: '1000001', teacher: 'CD' });
		fakeServices({ '1000001': [pass()] });

		await checkCtrsRecords(db, fakeEnv({ refuse: true }).env, NOW);
		expect((await row('1')).ctrsNotice).toBeNull();

		const { env, sent } = fakeEnv();
		await checkCtrsRecords(db, env, NOW);
		expect(sent()).toHaveLength(1);
	});

	it("tells once, and doesn't move or count an error, when the record names no instructor", async () => {
		await addCard({ id: '1', cid: '1000001' });
		const jira = fakeServices({ '1000001': [pass({ instructor_id: null })] });
		const { env, sent } = fakeEnv();

		const first = await checkCtrsRecords(db, env, NOW);
		const second = await checkCtrsRecords(db, env, NOW);

		expect(first.ratingExam).toEqual({ checked: 1, passed: 0, failed: 0, told: 1, errors: 0 });
		expect(second.ratingExam).toEqual({ checked: 1, passed: 0, failed: 0, told: 0, errors: 0 });
		expect(sent()).toHaveLength(1);
		expect(sent()[0].description).toEqual(
			"Jo Rivera (1000001)'s Advanced Local Control (A-LC) has a CTRS record of October 25, 2026 giving a pass, but VATUSA names no instructor on it, so it can't be checked against their teacher on the card (AB). The card was not moved. Check the record on VATUSA, and move the card by hand if it stands."
		);
		expect(jira.comments('TRK-1')).toEqual([]);
		expect((await row('1')).status).toBe('rating-exam');
	});

	it("carries on to the next card after one student's records cannot be read", async () => {
		await addCard({ id: '1', cid: '1000001' });
		await addCard({ id: '2', cid: '1000002' });
		fakeServices({ '1000001': 'down', '1000002': [pass()] });
		const { env } = fakeEnv();

		const result = await checkCtrsRecords(db, env, NOW);

		expect(result.ratingExam).toEqual({ checked: 2, passed: 1, failed: 0, told: 0, errors: 1 });
		expect((await row('2')).status).toBe('certification-update');
	});

	it('skips a card with no status_since', async () => {
		await addCard({ id: '1', cid: '1000001', statusSince: null });
		const jira = fakeServices({ '1000001': [pass()] });
		const { env } = fakeEnv();

		const result = await checkCtrsRecords(db, env, NOW);

		expect(result.ratingExam.checked).toBe(0);
		expect(jira.comments('TRK-1')).toEqual([]);
	});

	describe('Custom Training', () => {
		it('moves the only open card on a record of any position type', async () => {
			await addCard({ id: '1', cid: '1000001', course: 'CUSTOM' });
			await addCard({ id: '2', cid: '1000001', course: 'S-GC', status: 'completed' });
			fakeServices({ '1000001': [pass({ position: 'XXX_CTR' })] });
			const { env } = fakeEnv();

			const result = await checkCtrsRecords(db, env, NOW);

			expect(result.ratingExam).toMatchObject({ passed: 1 });
			expect((await row('1')).status).toBe('certification-update');
		});

		it("tells, and doesn't move, with another open card", async () => {
			await addCard({ id: '1', cid: '1000001', course: 'CUSTOM' });
			await addCard({ id: '2', cid: '1000001', course: 'E-RC', status: 'in-training' });
			const jira = fakeServices({ '1000001': [pass({ position: 'XXX_CTR' })] });
			const { env, sent } = fakeEnv();

			const result = await checkCtrsRecords(db, env, NOW);

			expect(result.ratingExam).toMatchObject({ passed: 0, told: 1 });
			expect(sent()[0].description).toBe(
				"Jo Rivera (1000001) has a CTRS record of October 25, 2026 giving a pass at XXX_CTR, but more than one of their courses could be the one it's for. The card was not moved."
			);
			expect((await row('1')).status).toBe('rating-exam');
			expect(jira.comments('TRK-1')).toEqual([]);
		});

		it.each([
			['before', ['s', 'c']],
			['after', ['c', 's']]
		])(
			'judges the other card as the run found it, examined %s the Custom card; a told record stays unmoved',
			async (_, order) => {
				// The half reads the oldest request first: `order` is the order it examines them.
				for (const [i, id] of order.entries()) {
					await addCard({
						id,
						cid: '1000001',
						course: id === 's' ? 'S-GC' : 'CUSTOM',
						createdAt: new Date(Date.UTC(2026, 9, 1, 0, i))
					});
				}
				const gnd = pass({ position: 'XXX_GND' });
				fakeServices({ '1000001': [gnd] });
				const { env, sent } = fakeEnv();

				// The S-GC pass moves S-GC on, but the Custom card is still not moved.
				const first = await checkCtrsRecords(db, env, NOW);
				expect(first.ratingExam).toMatchObject({ passed: 1, told: 1 });
				expect((await row('s')).status).toBe('certification-update');
				expect((await row('c')).status).toBe('rating-exam');
				expect((await row('c')).ctrsNotice).toBe('501');
				expect(unclear(sent())).toBe(1);

				// A second run, with the other card gone: the told record still doesn't move it.
				const second = await checkCtrsRecords(db, env, NOW);
				expect(second.ratingExam).toMatchObject({ passed: 0, told: 0, errors: 0 });
				expect((await row('c')).status).toBe('rating-exam');
				expect(unclear(sent())).toBe(1);

				// A newer record is judged afresh: it is now the only open card.
				fakeServices({
					'1000001': [
						gnd,
						pass({ id: 502, session_date: '2026-10-26 19:00:00', position: 'XXX_CTR' })
					]
				});
				const third = await checkCtrsRecords(db, env, NOW);
				expect(third.ratingExam).toMatchObject({ passed: 1 });
				expect((await row('c')).status).toBe('certification-update');
			}
		);
	});

	it.each([
		['is down', 'down'],
		['answers 500', 500]
	] as const)(
		'stops before reading or writing anything while identity %s for one teacher',
		async (_, reply) => {
			await addCard({ id: '1', cid: '1000001' });
			users = { ...usersWithInitials({ '1000900': 'CD' }), '1000800': reply };
			const jira = fakeServices({ '1000001': [pass()] });
			const { env, sent } = fakeEnv();

			await expect(checkCtrsRecords(db, env, NOW)).rejects.toBeInstanceOf(InitialsUnavailable);

			// Nothing went to Jira: the examiner would have been written by CID.
			expect(jira.calls).toEqual([]);
			expect(sent()).toEqual([]);
			expect((await row('1')).status).toBe('rating-exam');
		}
	);

	it('does nothing without a VATUSA key', async () => {
		await addCard({ id: '1', cid: '1000001' });
		const { env } = fakeEnv();
		const result = await checkCtrsRecords(db, { ...env, VATUSA_API_KEY: '' }, NOW);
		expect(result).toMatchObject({
			skipped: 'no-api-key',
			ratingExam: { checked: 0 },
			inTraining: { checked: 0 }
		});
	});
});

describe('the ctrs records job, In Training half', () => {
	const recommend = (overrides: Partial<Record> = {}) =>
		pass({ ots_status: 3, instructor_id: 1000900, ...overrides });

	const addTraining = (overrides: Partial<InsertEnrollment> & { id: string; cid: string }) =>
		addCard({ status: 'in-training', teacher: 'CD', ...overrides });

	it("moves the teacher's Recommend to Rating Exam, dated from the session", async () => {
		await addTraining({ id: '1', cid: '1000001' });
		const jira = fakeServices({ '1000001': [recommend()] });
		const { env } = fakeEnv();

		const result = await checkCtrsRecords(db, env, NOW);

		expect(result.inTraining).toEqual({ checked: 1, moved: 1, told: 0, errors: 0 });
		expect(result.ratingExam.checked).toBe(0);
		expect(jira.writes('TRK-1')).toContainEqual({ [JIRA_FIELDS.trainingCompleted]: '2026-10-25' });
		expect(jira.comments('TRK-1')).toContain(
			"Recommended for a rating exam: CTRS record 501 of 2026-10-25, filed by Casey Dunn (1000900), found in VATUSA's records. (through training.flyindycenter.com)"
		);
		expect((await row('1')).status).toBe('rating-exam');
	});

	// A-LC examines for S2, VATSIM's rating 3.
	const onRoster = (cid: string, rating: number, ratingShort: string) =>
		db.insert(rosterMembersTable).values({
			cid,
			firstName: 'Jo',
			lastName: 'Rivera',
			rating,
			ratingShort,
			membership: 'home',
			facility: 'ZID',
			data: {} as VatusaRosterMember
		});

	it("moves the teacher's Recommend for a student who already holds the rating to Audit, with the same date and comment", async () => {
		await addTraining({ id: '1', cid: '1000001' });
		await onRoster('1000001', 3, 'S2');
		const jira = fakeServices({ '1000001': [recommend()] });
		const { env } = fakeEnv();

		const result = await checkCtrsRecords(db, env, NOW);

		expect(result.inTraining).toEqual({ checked: 1, moved: 1, told: 0, errors: 0 });
		expect(jira.moves()).toEqual([expect.objectContaining({ issue: 'TRK-1', to: 'Audit' })]);
		expect(jira.writes('TRK-1')).toContainEqual({ [JIRA_FIELDS.trainingCompleted]: '2026-10-25' });
		expect(jira.comments('TRK-1')).toContain(
			"Recommended for a rating exam: CTRS record 501 of 2026-10-25, filed by Casey Dunn (1000900), found in VATUSA's records. (through training.flyindycenter.com)"
		);
		expect((await row('1')).status).toBe('certification-update');
	});

	it("moves the teacher's Recommend for a student below the rating to Rating Exam", async () => {
		await addTraining({ id: '1', cid: '1000001' });
		await onRoster('1000001', 2, 'S1');
		const jira = fakeServices({ '1000001': [recommend()] });
		const { env } = fakeEnv();

		await checkCtrsRecords(db, env, NOW);

		expect(jira.moves()).toEqual([expect.objectContaining({ issue: 'TRK-1', to: 'Rating Exam' })]);
		expect((await row('1')).status).toBe('rating-exam');
	});

	it("tells once, and doesn't move, when another instructor filed it", async () => {
		await addTraining({ id: '1', cid: '1000001', teacher: 'AB' });
		const jira = fakeServices({ '1000001': [recommend()] });
		const { env, sent } = fakeEnv();

		const first = await checkCtrsRecords(db, env, NOW);
		const second = await checkCtrsRecords(db, env, NOW);

		expect(first.inTraining).toMatchObject({ moved: 0, told: 1 });
		expect(second.inTraining).toMatchObject({ moved: 0, told: 0 });
		expect(sent()).toHaveLength(1);
		expect(sent()[0].description).toBe(
			"Jo Rivera (1000001)'s Advanced Local Control (A-LC) has a CTRS record of October 25, 2026 recommending a rating exam, filed by Casey Dunn, who isn't their teacher on the card (AB). The card was not moved. Ask the teacher to mark the training complete on /teach, or move the card by hand."
		);
		expect((await row('1')).ctrsNotice).toBe('501');
		expect((await row('1')).status).toBe('in-training');
		expect(jira.comments('TRK-1')).toEqual([]);
	});

	it("tells, and doesn't move, when a former teacher files it and the card's pair is a current teacher's now", async () => {
		// Casey has left, and the pair they still hold in identity is now the
		// other teacher's: the card naming CD is that teacher's, not Casey's.
		await db
			.update(teachersTable)
			.set({ removedAt: new Date('2026-10-01T00:00:00Z') })
			.where(eq(teachersTable.cid, '1000900'));
		users = usersWithInitials({ '1000800': 'CD', '1000900': 'CD' });
		await addTraining({ id: '1', cid: '1000001' });
		const jira = fakeServices({ '1000001': [recommend()] });
		const { env, sent } = fakeEnv();

		const result = await checkCtrsRecords(db, env, NOW);

		expect(result.inTraining).toEqual({ checked: 1, moved: 0, told: 1, errors: 0 });
		expect(sent()[0].description).toEqual(
			"Jo Rivera (1000001)'s Advanced Local Control (A-LC) has a CTRS record of October 25, 2026 recommending a rating exam, filed by Casey Dunn, who isn't their teacher on the card (CD). The card was not moved. Ask the teacher to mark the training complete on /teach, or move the card by hand."
		);
		expect((await row('1')).status).toBe('in-training');
		expect(jira.comments('TRK-1')).toEqual([]);
	});

	it("still moves a former teacher's Recommend on a card naming a pair nobody on the roster has", async () => {
		await db
			.update(teachersTable)
			.set({ removedAt: new Date('2026-10-01T00:00:00Z') })
			.where(eq(teachersTable.cid, '1000900'));
		await addTraining({ id: '1', cid: '1000001' });
		fakeServices({ '1000001': [recommend()] });
		const { env } = fakeEnv();

		const result = await checkCtrsRecords(db, env, NOW);

		expect(result.inTraining).toEqual({ checked: 1, moved: 1, told: 0, errors: 0 });
		expect((await row('1')).status).toBe('rating-exam');
	});

	it('tells when the card has no teacher', async () => {
		await addTraining({ id: '1', cid: '1000001', teacher: null });
		fakeServices({ '1000001': [recommend()] });
		const { env, sent } = fakeEnv();

		const result = await checkCtrsRecords(db, env, NOW);

		expect(result.inTraining).toMatchObject({ moved: 0, told: 1 });
		expect(sent()[0].description).toEqual(
			"Jo Rivera (1000001)'s Advanced Local Control (A-LC) has a CTRS record of October 25, 2026 recommending a rating exam, filed by Casey Dunn, who isn't their teacher on the card (no teacher). The card was not moved. Ask the teacher to mark the training complete on /teach, or move the card by hand."
		);
		expect((await row('1')).status).toBe('in-training');
	});

	it('ignores a Recommend from before status_since', async () => {
		await addTraining({ id: '1', cid: '1000001' });
		fakeServices({ '1000001': [recommend({ session_date: '2026-10-19 19:00:00' })] });
		const { env, sent } = fakeEnv();

		const result = await checkCtrsRecords(db, env, NOW);

		expect(result.inTraining).toEqual({ checked: 1, moved: 0, told: 0, errors: 0 });
		expect(sent()).toEqual([]);
	});

	describe('Custom Training', () => {
		it('moves the only open card on a Recommend of any position type', async () => {
			await addTraining({ id: '1', cid: '1000001', course: 'CUSTOM' });
			await addCard({ id: '2', cid: '1000001', course: 'S-GC', status: 'completed' });
			fakeServices({ '1000001': [recommend({ position: 'XXX_CTR' })] });
			const { env } = fakeEnv();

			const result = await checkCtrsRecords(db, env, NOW);

			expect(result.inTraining).toMatchObject({ moved: 1 });
			expect((await row('1')).status).toBe('rating-exam');
		});

		it("tells, and doesn't move, with another open card", async () => {
			await addTraining({ id: '1', cid: '1000001', course: 'CUSTOM' });
			await addCard({ id: '2', cid: '1000001', course: 'S-GC', status: 'in-training' });
			const jira = fakeServices({ '1000001': [recommend({ position: 'XXX_CTR' })] });
			const { env, sent } = fakeEnv();

			const result = await checkCtrsRecords(db, env, NOW);

			expect(result.inTraining).toMatchObject({ moved: 0, told: 1 });
			expect(sent()[0].description).toBe(
				"Jo Rivera (1000001) has a CTRS record of October 25, 2026 recommending a rating exam at XXX_CTR, but more than one of their courses could be the one it's for. The card was not moved."
			);
			expect((await row('1')).status).toBe('in-training');
			expect(jira.comments('TRK-1')).toEqual([]);
		});

		it.each([
			['before', ['s', 'c']],
			['after', ['c', 's']]
		])(
			'never moves a Custom card on a record it was told about, the other card examined %s it',
			async (_, order) => {
				for (const id of order) {
					await addTraining(
						id === 's'
							? { id, cid: '1000001', course: 'S-GC' }
							: { id, cid: '1000001', course: 'CUSTOM' }
					);
				}
				fakeServices({ '1000001': [recommend({ position: 'XXX_GND' })] });
				const { env, sent } = fakeEnv();

				// The S-GC Recommend moves S-GC on, but the Custom card is still not moved.
				const first = await checkCtrsRecords(db, env, NOW);
				expect(first.inTraining).toMatchObject({ moved: 1, told: 1 });
				expect((await row('s')).status).toBe('rating-exam');
				expect((await row('c')).status).toBe('in-training');
				expect((await row('c')).ctrsNotice).toBe('501');
				expect(unclear(sent())).toBe(1);

				// The other card leaves; the told record still doesn't move the Custom card.
				await db
					.update(enrollmentsTable)
					.set({ status: 'completed' })
					.where(eq(enrollmentsTable.id, 's'));
				const second = await checkCtrsRecords(db, env, NOW);
				expect(second.inTraining).toMatchObject({ moved: 0, told: 0, errors: 0 });
				expect((await row('c')).status).toBe('in-training');
				expect(unclear(sent())).toBe(1);

				// A newer record is judged afresh: it is now the only open card.
				fakeServices({
					'1000001': [
						recommend({ position: 'XXX_GND' }),
						recommend({ id: 502, session_date: '2026-10-26 19:00:00', position: 'XXX_CTR' })
					]
				});
				const third = await checkCtrsRecords(db, env, NOW);
				expect(third.inTraining).toMatchObject({ moved: 1 });
				expect((await row('c')).status).toBe('rating-exam');
			}
		);
		it('judges the other card as the run found it, though the Rating Exam half moves it first', async () => {
			await addCard({ id: 's', cid: '1000001', course: 'S-GC' });
			await addTraining({ id: 'c', cid: '1000001', course: 'CUSTOM' });
			// The pass is by someone who didn't teach them: CD's Recommend is S-GC
			// lesson time, so by the 40% rule CD couldn't examine.
			fakeServices({
				'1000001': [
					pass({ id: 501, position: 'XXX_GND', instructor_id: 1000555 }),
					recommend({ id: 502, position: 'XXX_GND' })
				]
			});
			const { env, sent } = fakeEnv();

			// S-GC passes in the Rating Exam half, before the Custom card is examined.
			const first = await checkCtrsRecords(db, env, NOW);
			expect(first.ratingExam).toMatchObject({ passed: 1 });
			expect(first.inTraining).toMatchObject({ moved: 0, told: 1 });
			expect((await row('s')).status).toBe('certification-update');
			expect((await row('c')).status).toBe('in-training');
			expect((await row('c')).ctrsNotice).toBe('502');
			expect(unclear(sent())).toBe(1);

			const second = await checkCtrsRecords(db, env, NOW);
			expect(second.inTraining).toMatchObject({ moved: 0, told: 0, errors: 0 });
			expect((await row('c')).status).toBe('in-training');
			expect(unclear(sent())).toBe(1);
		});
	});

	describe('which cards are read', () => {
		it('reads only In Training cards on a course that can end in an exam', async () => {
			await addTraining({ id: '1', cid: '1000001', course: 'A-GC' });
			await addTraining({ id: '2', cid: '1000002', course: 'S-LC' });
			await addTraining({ id: '3', cid: '1000003', course: 'T-RC' });
			await addTraining({ id: '4', cid: '1000004', course: 'CUSTOM' });
			await addTraining({ id: '5', cid: '1000005', statusSince: null });
			await addTraining({ id: '6', cid: '1000006', jiraIssueKey: null });
			await addTraining({ id: '7', cid: '1000007', withdrawnAt: NOW });
			await addCard({ id: '8', cid: '1000008' });
			fakeServices({});
			const { env } = fakeEnv();

			const result = await checkCtrsRecords(db, env, NOW);

			expect(result.inTraining.checked).toBe(2);
			expect((await row('3')).ctrsCheckedAt).toEqual(NOW);
			expect((await row('4')).ctrsCheckedAt).toEqual(NOW);
			for (const id of ['1', '2', '5', '6', '7', '8']) {
				expect((await row(id)).ctrsCheckedAt).toBeNull();
			}
		});

		it('reads at most 20, the least recently checked first and never checked first of all', async () => {
			for (let i = 1; i <= 25; i += 1) {
				await addTraining({
					id: String(i),
					cid: String(1001000 + i),
					// 1-5 never checked; the rest checked at ascending times, 6 the oldest.
					ctrsCheckedAt: i <= 5 ? null : new Date(Date.UTC(2026, 9, 1, 0, i))
				});
			}
			fakeServices({});
			const { env } = fakeEnv();

			const first = await checkCtrsRecords(db, env, NOW);

			expect(first.inTraining.checked).toBe(20);
			// The 20 are 1-5 (never) and 6-20; 21-25, checked most recently, wait.
			for (let i = 1; i <= 20; i += 1) expect((await row(String(i))).ctrsCheckedAt).toEqual(NOW);
			for (let i = 21; i <= 25; i += 1) {
				expect((await row(String(i))).ctrsCheckedAt).not.toEqual(NOW);
			}

			const second = await checkCtrsRecords(db, env, NOW);
			expect(second.inTraining.checked).toBe(20);
			expect((await row('25')).ctrsCheckedAt).toEqual(NOW);
		});

		it('stamps a card whose read failed, and goes on to the next', async () => {
			await addTraining({ id: '1', cid: '1000001' });
			await addTraining({ id: '2', cid: '1000002' });
			fakeServices({ '1000001': 'down', '1000002': [recommend()] });
			const { env } = fakeEnv();

			const result = await checkCtrsRecords(db, env, NOW);

			expect(result.inTraining).toEqual({ checked: 2, moved: 1, told: 0, errors: 1 });
			expect((await row('1')).ctrsCheckedAt).toEqual(NOW);
			expect((await row('1')).status).toBe('in-training');
			expect((await row('2')).status).toBe('rating-exam');
		});
	});
});

describe('the ctrs records job, for a gradesheet student', () => {
	const recommend = (overrides: Partial<Record> = {}) =>
		pass({ ots_status: 3, instructor_id: 1000900, ...overrides });

	/** In Training on gradesheets, edition x-gc-v1 kept, taught by CD; X-GC-1 passed unless told. */
	const addStudent = (overrides: Partial<InsertEnrollment> = {}) =>
		addCard({
			id: '1',
			cid: '1000001',
			status: 'in-training',
			teacher: 'CD',
			editionId: 'x-gc-v1',
			editionNumber: 1,
			lessonPasses: { 'plan-x-gc-1': 'sheet-0' },
			...overrides
		});

	/** A gradesheet of theirs that recommended them, filed in October. */
	const addSheet = (overrides: Parameters<typeof seedGradesheet>[1] = {}) =>
		seedGradesheet(db, {
			id: 'sheet-9',
			enrollmentId: '1',
			cid: '1000001',
			teacherCid: '1000900',
			endsCourse: 'rating-exam',
			startedAt: new Date('2026-10-25T19:00:00Z'),
			filedAt: new Date('2026-10-25T20:00:00Z'),
			...overrides
		});

	const ALL_PASSED = { 'plan-x-gc-1': 'sheet-0', 'plan-x-gc-2': 'sheet-9' };

	it('skips the record its gradesheet filed, by the id kept', async () => {
		await addStudent({ lessonPasses: ALL_PASSED });
		await addSheet({ vatusaRecordId: 501 });
		const jira = fakeServices({ '1000001': [recommend()] });
		const { env, sent } = fakeEnv();

		const result = await checkCtrsRecords(db, env, NOW);

		expect(result.inTraining).toEqual({ checked: 1, moved: 0, told: 0, errors: 0 });
		expect(sent()).toEqual([]);
		expect(jira.calls).toEqual([]);
		expect((await row('1')).ctrsNotice).toBeNull();
	});

	it('skips the record its gradesheet filed, by its link, before the id is kept', async () => {
		await addStudent({ lessonPasses: ALL_PASSED });
		await addSheet({ vatusaRecordId: null });
		const jira = fakeServices({
			'1000001': [
				recommend({
					notes: `<p>Made-up notes</p><p><a href="x">${gradesheetLink('sheet-9')}</a></p>`
				})
			]
		});
		const { env, sent } = fakeEnv();

		const result = await checkCtrsRecords(db, env, NOW);

		expect(result.inTraining).toEqual({ checked: 1, moved: 0, told: 0, errors: 0 });
		expect(sent()).toEqual([]);
		expect(jira.calls).toEqual([]);
	});

	it('skips a pass its gradesheet filed at Rating Exam', async () => {
		await addStudent({ status: 'rating-exam', teacher: 'AB' });
		await addSheet({ vatusaRecordId: 501, endsCourse: null });
		const jira = fakeServices({ '1000001': [pass()] });
		const { env, sent } = fakeEnv();

		const result = await checkCtrsRecords(db, env, NOW);

		expect(result.ratingExam).toEqual({ checked: 1, passed: 0, failed: 0, told: 0, errors: 0 });
		expect(sent()).toEqual([]);
		expect(jira.calls).toEqual([]);
		expect((await row('1')).status).toBe('rating-exam');
	});

	it("moves nothing on someone else's Recommend, and tells the admins once what is still to pass", async () => {
		await addStudent();
		const jira = fakeServices({ '1000001': [recommend({ instructor_id: 1000555 })] });
		const { env, sent } = fakeEnv();

		const first = await checkCtrsRecords(db, env, NOW);
		const second = await checkCtrsRecords(db, env, NOW);

		expect(first.inTraining).toEqual({ checked: 1, moved: 0, told: 1, errors: 0 });
		expect(second.inTraining).toEqual({ checked: 1, moved: 0, told: 0, errors: 0 });
		expect(sent()).toHaveLength(1);
		expect(sent()[0].description).toBe(
			"Jo Rivera (1000001)'s Advanced Local Control (A-LC) has a CTRS record of October 25, 2026 recommending a rating exam, filed by 1000555. Jo Rivera still has gradesheets to pass: X-GC-2. The card was not moved."
		);
		expect((await row('1')).ctrsNotice).toBe('501');
		expect((await row('1')).status).toBe('in-training');
		expect(jira.calls).toEqual([]);
	});

	it("moves nothing on their teacher's Recommend with everything passed, and says the teacher can mark training complete", async () => {
		await addStudent({ lessonPasses: ALL_PASSED });
		const jira = fakeServices({ '1000001': [recommend()] });
		const { env, sent } = fakeEnv();

		const result = await checkCtrsRecords(db, env, NOW);

		expect(result.inTraining).toEqual({ checked: 1, moved: 0, told: 1, errors: 0 });
		expect(sent()[0].description).toBe(
			"Jo Rivera (1000001)'s Advanced Local Control (A-LC) has a CTRS record of October 25, 2026 recommending a rating exam, filed by Casey Dunn. Jo Rivera has passed every lesson plan: their teacher can mark training complete on /teach. The card was not moved."
		);
		expect((await row('1')).status).toBe('in-training');
		expect(jira.calls).toEqual([]);
	});

	it('tells nobody, and tries again next run, while the edition cannot be read', async () => {
		await addStudent();
		fakeServices({ '1000001': [recommend({ instructor_id: 1000555 })] });
		cms.fail('down');
		const { env, sent } = fakeEnv();

		const first = await checkCtrsRecords(db, env, NOW);
		expect(first.inTraining).toEqual({ checked: 1, moved: 0, told: 0, errors: 1 });
		expect(sent()).toEqual([]);
		expect((await row('1')).ctrsNotice).toBeNull();

		cms.recover();
		const second = await checkCtrsRecords(db, env, NOW);
		expect(second.inTraining).toMatchObject({ told: 1, errors: 0 });
	});

	it("moves the card on their teacher's Recommend after Needs CATP, as for any student", async () => {
		await addStudent({ gradesheetsEndedOn: '2026-10-21' });
		fakeServices({ '1000001': [recommend()] });
		const { env } = fakeEnv();

		const result = await checkCtrsRecords(db, env, NOW);

		expect(result.inTraining).toEqual({ checked: 1, moved: 1, told: 0, errors: 0 });
		expect((await row('1')).status).toBe('rating-exam');
		expect((await row('1')).ctrsNotice).toBeNull();
	});
});

describe('the ctrs records job, saving each teacher’s share', () => {
	const lesson = (id: number, instructor: number) =>
		pass({ id, instructor_id: instructor, ots_status: 0, session_date: '2026-10-10 19:00:00' });

	/** The saved seconds by teacher CID, or null when none are saved. */
	const saved = async (id: string) => {
		const read = await readSavedShares(db, { id });
		if (read.from !== 'saved') return null;
		return read.shares.known ? Object.fromEntries(read.shares.byTeacher) : {};
	};

	it('saves the shares of every student at Rating Exam, a gradesheet’s lessons included', async () => {
		await addCard({ id: '1', cid: '1000001' });
		await seedGradesheet(db, { id: 'sheet-5', cid: '1000001', vatusaRecordId: 602 });
		fakeServices({ '1000001': [lesson(601, 1000800), lesson(602, 1000900), lesson(603, 1000900)] });
		const { env } = fakeEnv();

		const result = await checkCtrsRecords(db, env, NOW);

		expect(result.ratingExam).toEqual({ checked: 1, passed: 0, failed: 0, told: 0, errors: 0 });
		expect(await saved('1')).toEqual({ '1000800': 3600, '1000900': 7200 });
		expect((await readSavedShares(db, { id: '1' })).readAt).toEqual(NOW);
	});

	it('leaves the saved shares as they were when VATUSA fails', async () => {
		await addCard({ id: '1', cid: '1000001' });
		const before = new Date('2026-10-27T12:00:00Z');
		await saveShares(
			db,
			{ id: '1' },
			{ known: true, totalSeconds: 60, byTeacher: new Map([['1000800', 60]]) },
			before
		);
		fakeServices({ '1000001': 'down' });
		const { env } = fakeEnv();

		const result = await checkCtrsRecords(db, env, NOW);

		expect(result.ratingExam).toMatchObject({ errors: 1 });
		expect(await saved('1')).toEqual({ '1000800': 60 });
		expect((await readSavedShares(db, { id: '1' })).readAt).toEqual(before);
	});

	it('saves none for a student In Training', async () => {
		await addCard({ id: '1', cid: '1000001', status: 'in-training' });
		fakeServices({ '1000001': [lesson(601, 1000800)] });
		const { env } = fakeEnv();

		await checkCtrsRecords(db, env, NOW);

		expect(await saved('1')).toBeNull();
	});

	it('forgets the saved shares once the card leaves Rating Exam', async () => {
		await addCard({ id: '1', cid: '1000001' });
		fakeServices({ '1000001': [lesson(601, 1000800), pass()] });
		const { env } = fakeEnv();

		const result = await checkCtrsRecords(db, env, NOW);

		expect(result.ratingExam).toMatchObject({ passed: 1 });
		expect((await row('1')).status).toBe('certification-update');
		expect(await saved('1')).toBeNull();
	});
});

describe('the ctrs records job, by the 40% rule', () => {
	/** A lesson on TWR before the exam, `hours` long. */
	const lesson = (id: number, instructor: number, hours: number) => ({
		...pass({ id, instructor_id: instructor, ots_status: 0, session_date: '2026-10-10 19:00:00' }),
		duration: `0${hours}:00:00`
	});

	it("tells the training admins once when the examiner gave more than 40%, and doesn't move the card", async () => {
		await addCard({ id: '1', cid: '1000001' });
		const jira = fakeServices({
			'1000001': [lesson(601, 1000900, 3), lesson(602, 1000800, 2), pass()]
		});
		const { env, sent } = fakeEnv();

		const first = await checkCtrsRecords(db, env, NOW);
		const second = await checkCtrsRecords(db, env, NOW);

		expect(first.ratingExam).toMatchObject({ told: 1, passed: 0, errors: 0 });
		expect(second.ratingExam).toMatchObject({ told: 0, passed: 0, errors: 0 });
		expect(sent()).toHaveLength(1);
		expect(sent()[0].description).toEqual(
			"Jo Rivera (1000001)'s Advanced Local Control (A-LC) has a CTRS record of October 25, 2026 giving a pass, filed by Casey Dunn, who gave 60% of their training. The card was not moved: a teacher who gave more than 40% of the training can't examine. Check the record on VATUSA, and move the card by hand if it stands."
		);
		expect(jira.comments('TRK-1')).toEqual([]);
		expect((await row('1')).status).toBe('rating-exam');
	});

	it('moves the card on a pass by an examiner over 40% whom a training admin allowed', async () => {
		await addCard({
			id: '1',
			cid: '1000001',
			allowedExaminers: [{ cid: '1000900', by: '3000001', at: 1_760_000_000_000 }]
		});
		fakeServices({ '1000001': [lesson(601, 1000900, 3), lesson(602, 1000800, 2), pass()] });
		const { env } = fakeEnv();

		const result = await checkCtrsRecords(db, env, NOW);

		expect(result.ratingExam).toMatchObject({ passed: 1, told: 0, errors: 0 });
		expect((await row('1')).status).toBe('certification-update');
	});

	it("moves the card on the student's teacher's pass when they gave 40%", async () => {
		await addCard({ id: '1', cid: '1000001', teacher: 'CD' });
		fakeServices({ '1000001': [lesson(601, 1000900, 2), lesson(602, 1000800, 3), pass()] });
		const { env } = fakeEnv();

		const result = await checkCtrsRecords(db, env, NOW);

		expect(result.ratingExam).toMatchObject({ passed: 1, told: 0, errors: 0 });
		expect((await row('1')).status).toBe('certification-update');
	});

	describe('Custom Training, where the shares can’t be told', () => {
		it('moves the card on a pass by anyone but the student’s teacher, whatever they taught', async () => {
			await addCard({ id: '1', cid: '1000001', course: 'CUSTOM' });
			// CD taught every hour on record: on a rated course that would be 100%.
			fakeServices({ '1000001': [lesson(601, 1000900, 3), pass()] });
			const { env } = fakeEnv();

			const result = await checkCtrsRecords(db, env, NOW);

			expect(result.ratingExam).toMatchObject({ passed: 1, told: 0, errors: 0 });
			expect((await row('1')).status).toBe('certification-update');
		});

		it("tells, and doesn't move, on the student's teacher's pass, whatever little they taught", async () => {
			await addCard({ id: '1', cid: '1000001', course: 'CUSTOM', teacher: 'CD' });
			// CD taught 1 hour of 5.
			fakeServices({
				'1000001': [lesson(601, 1000900, 1), lesson(602, 1000800, 4), pass()]
			});
			const { env } = fakeEnv();

			const result = await checkCtrsRecords(db, env, NOW);

			expect(result.ratingExam).toMatchObject({ passed: 0, told: 1, errors: 0 });
			expect((await row('1')).status).toBe('rating-exam');
		});
	});
});
