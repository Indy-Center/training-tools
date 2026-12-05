import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database } from '$lib/server/db';
import { testDb } from '$lib/server/test-db';
import { enrollmentsTable, type InsertEnrollment } from '$lib/db/schema/enrollments';
import { rosterMembersTable } from '$lib/db/schema/roster';
import { teachersTable } from '$lib/db/schema/teachers';
import type { VatusaRosterMember } from '$lib/types/vatusa';
import { JIRA_FIELDS } from '$lib/server/jira/fields';
import { RE_INSTRUCTOR_FIELD, TEACHER_FIELD } from '$lib/server/jira/status';
import {
	IDENTITY_ENV,
	identityBeside,
	testSession,
	usersWithInitials,
	type Reply
} from '$lib/testing/identity';
import { describeNamedActions } from '$lib/testing/named-actions';
import { Role } from '$lib/utils/permissions';
import { routeFetch } from '$lib/testing/fetch';
import { defaultTransitions, fakeBoard } from '$lib/testing/jira';
import { fakeVatusaRecords } from '$lib/testing/vatusa';
import { saveShares } from '$lib/server/enrollments/training-share';
import { actions, load } from './+page.server';

/**
 * Enrollment details on `/students/[cid]/enrollments/[key]`: the `edit`
 * action, and the choices the load gives its form. In-memory D1, Jira stubbed
 * at `fetch`.
 */

const env = {
	JIRA_BASE_URL: 'https://jira.test',
	JIRA_PROJECT_KEY: 'TRK',
	JIRA_USER_EMAIL: 'bot@example.com',
	JIRA_API_TOKEN: 'token',
	...IDENTITY_ENV
} as unknown as Partial<Env>;

const admin = testSession({ cid: '3000001', name: 'Sam Admin' }, [Role.ADMIN]);
const studentsOnly = testSession({ cid: '3000002', name: 'Sam Admin' }, [Role.STUDENTS]);

let db: Database;

/** Two teachers on the roster, whose initials are SW and HI. */
const SW = '3000100';
const HI = '3000101';

beforeEach(async () => {
	db = testDb();
	await db.insert(teachersTable).values([
		{ cid: SW, roles: ['INS'] },
		{ cid: HI, roles: ['INS'] }
	]);
	vi.spyOn(console, 'error').mockImplementation(() => {});
	vi.spyOn(console, 'log').mockImplementation(() => {});
	vi.spyOn(console, 'warn').mockImplementation(() => {});
	vi.spyOn(console, 'info').mockImplementation(() => {});
	await db.insert(rosterMembersTable).values({
		cid: '1000001',
		firstName: 'Jo',
		lastName: 'Rivera',
		rating: 3,
		ratingShort: 'S2',
		membership: 'home',
		facility: 'ZID',
		data: {} as VatusaRosterMember
	});
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

async function addRow(overrides: Partial<InsertEnrollment> = {}) {
	await db.insert(enrollmentsTable).values({
		id: 'e1',
		cid: '1000001',
		course: 'T-RC',
		status: 'needs-catp',
		submittedName: 'Jo R',
		jiraIssueKey: 'TRK-9001',
		teacher: 'SW',
		reInstructor: 'HI',
		...overrides
	});
}

/** Nothing was written to the card: no field, no move, no comment. */
function expectNoWrites(board: ReturnType<typeof stubBoard>) {
	expect(board.writes()).toEqual([]);
	expect(board.moves()).toEqual([]);
	expect(board.comments()).toEqual([]);
}

/**
 * TRK-9001 at Needs CATP (or `status`), taught by SW and examined by HI, on
 * the shared fake board. A move it accepts changes its status, so the
 * read-back sees where it went.
 */
function stubBoard({
	status = 'Needs CATP',
	moveFails = false,
	/** Every Jira call answers 500. */
	down = false,
	fields = {} as Record<string, unknown>,
	/** Where the card's moves lead, by status name; the four below unless given. */
	offers = ['In Training', 'Removed', 'Completed', 'Audit'] as string[],
	/** Identity's answers by CID: the two teachers seeded below, SW and HI, unless given. */
	users = usersWithInitials({ [SW]: 'SW', [HI]: 'HI' }) as Record<string, Reply>
} = {}) {
	const board = fakeBoard(
		{
			'TRK-9001': {
				status,
				updated: '2026-10-20T10:00:00.000-0400',
				fields: {
					[TEACHER_FIELD]: { value: 'SW' },
					[RE_INSTRUCTOR_FIELD]: { value: 'HI' },
					[JIRA_FIELDS.trainingCompleted]: '2026-10-01',
					[JIRA_FIELDS.reCompleted]: '2026-10-05',
					[JIRA_FIELDS.teacherAssigned]: '2026-09-01',
					...fields
				}
			}
		},
		{
			options: { [RE_INSTRUCTOR_FIELD]: ['HI', 'SW', 'VATUSA'] },
			transitions: defaultTransitions(status).filter((transition) =>
				offers.includes(transition.to.name)
			)
		}
	);
	if (down) board.fail(() => true, 500);
	if (moveFails) board.refuseMoves();
	vi.stubGlobal('fetch', identityBeside(routeFetch(board), { users }).fetch);
	return board;
}

type EditEvent = Parameters<typeof actions.edit>[0];

function post(
	fields: Record<string, string>,
	session: unknown = admin,
	withEnv = env,
	cid = '1000001'
) {
	const body = new FormData();
	for (const [name, value] of Object.entries(fields)) body.set(name, value);
	return {
		locals: { db, session },
		params: { cid, key: 'TRK-9001' },
		request: new Request(`https://training.test/students/${cid}/enrollments/TRK-9001?/edit`, {
			method: 'POST',
			body
		}),
		platform: { env: withEnv }
	} as unknown as EditEvent;
}

const refused = (status: number, editError: string) => ({ status, data: { editError } });

describe('/students/[cid]/enrollments/[key] ?/edit access', () => {
	it('sends someone who manages students but is not a training admin home, before Jira', async () => {
		await addRow();
		const jira = stubBoard();

		await expect(async () =>
			actions.edit(post({ stage: 'In Training' }, studentsOnly))
		).rejects.toMatchObject({ status: 303, location: '/' });
		expect(jira.calls).toEqual([]);
	});

	it("refuses another controller's request, writing nothing", async () => {
		await addRow();
		const jira = stubBoard();

		const result = await actions.edit(post({ stage: 'In Training' }, admin, env, '1000999'));

		expect(result).toMatchObject(refused(404, 'No enrollment in the app for TRK-9001.'));
		expectNoWrites(jira);
	});
});

describe('/students/[cid]/enrollments/[key] ?/edit refusals', () => {
	it('refuses a request the student withdrew here, before Jira', async () => {
		await addRow({ withdrawnAt: new Date('2026-10-10T00:00:00Z'), status: 'withdrawn' });
		const jira = stubBoard();

		const result = await actions.edit(post({ trainingCompleted: '2026-10-02' }));

		expect(result).toMatchObject(
			refused(409, "Jo Rivera withdrew this request themselves; it can't be edited here.")
		);
		expect(jira.calls).toEqual([]);
	});

	it('refuses Completed posted by hand, before Jira', async () => {
		await addRow();
		const jira = stubBoard();

		const result = await actions.edit(post({ stage: 'Completed' }));

		expect(result).toMatchObject(refused(400, 'A card is completed from the audit.'));
		expect(jira.calls).toEqual([]);
	});

	it('refuses the student’s teacher as examiner, writing nothing', async () => {
		await addRow();
		const jira = stubBoard();

		const result = await actions.edit(post({ examiner: 'sw' }));

		expect(result).toMatchObject(refused(400, "The examiner can't be the student's teacher."));
		expectNoWrites(jira);
	});

	it('refuses initials as examiner when the card names the teacher by CID', async () => {
		await addRow({ teacher: SW });
		const jira = stubBoard({ fields: { [TEACHER_FIELD]: { value: SW } } });

		expect(await actions.edit(post({ examiner: 'sw' }))).toMatchObject(
			refused(400, "The examiner can't be the student's teacher.")
		);
		expectNoWrites(jira);
	});

	it('refuses a CID as examiner when the card names the teacher by initials', async () => {
		await addRow();
		const jira = stubBoard();

		expect(await actions.edit(post({ examiner: SW }))).toMatchObject(
			refused(400, "The examiner can't be the student's teacher.")
		);
		expectNoWrites(jira);
	});

	it('accepts an examiner who is a different person from the teacher', async () => {
		await addRow({ teacher: SW, reInstructor: null });
		const jira = stubBoard({
			fields: { [TEACHER_FIELD]: { value: SW }, [RE_INSTRUCTOR_FIELD]: null }
		});

		expect(await actions.edit(post({ examiner: 'HI' }))).toEqual({ edited: 'TRK-9001' });
		expect(jira.writes()).toEqual([{ [RE_INSTRUCTOR_FIELD]: { id: '100' } }]);
	});

	describe('by the 40% rule', () => {
		const keyed = { ...env, VATUSA_API_KEY: 'made-up-key' } as unknown as Partial<Env>;
		const OVER = "Hal Ito gave 60% of their training, so they can't examine.";

		/** The card at Needs CATP naming nobody as examiner, beside VATUSA's records: HI 3 hours on APP, SW 2. */
		async function withRecords(row: Partial<InsertEnrollment> = {}) {
			await addRow({ reInstructor: null, ...row });
			await db.insert(rosterMembersTable).values({
				cid: HI,
				firstName: 'Hal',
				lastName: 'Ito',
				rating: 8,
				ratingShort: 'I1',
				membership: 'home',
				facility: 'ZID',
				data: {} as VatusaRosterMember
			});
			const vatusa = fakeVatusaRecords({
				'1000001': [
					{ id: 82_001, instructor_id: Number(HI), position: 'XXX_APP', duration: '03:00:00' },
					{ id: 82_002, instructor_id: Number(SW), position: 'XXX_APP', duration: '02:00:00' }
				]
			});
			const board = stubBoard({ fields: { [RE_INSTRUCTOR_FIELD]: null } });
			vi.stubGlobal(
				'fetch',
				identityBeside(routeFetch(board, vatusa), {
					users: usersWithInitials({ [SW]: 'SW', [HI]: 'HI' })
				}).fetch
			);
			return { board, vatusa };
		}

		it('refuses an examiner who gave more than 40%, naming them and their share', async () => {
			const { board } = await withRecords();

			const result = await actions.edit(post({ examiner: 'HI' }, admin, keyed));

			expect(result).toMatchObject(refused(400, OVER));
			expectNoWrites(board);
		});

		it('accepts an examiner who gave more than 40% once a training admin allowed them', async () => {
			const { board } = await withRecords({
				allowedExaminers: [{ cid: HI, by: '3000001', at: 1_760_000_000_000 }]
			});

			expect(await actions.edit(post({ examiner: 'HI' }, admin, keyed))).toEqual({
				edited: 'TRK-9001'
			});
			expect(board.writes()).toEqual([{ [RE_INSTRUCTOR_FIELD]: { id: '100' } }]);
		});

		it('accepts the student’s teacher who gave 40%', async () => {
			const { board } = await withRecords();

			expect(await actions.edit(post({ examiner: 'SW' }, admin, keyed))).toEqual({
				edited: 'TRK-9001'
			});
			expect(board.writes()).toEqual([{ [RE_INSTRUCTOR_FIELD]: { id: '101' } }]);
		});

		it('always accepts VATUSA, without asking VATUSA', async () => {
			const { board, vatusa } = await withRecords();

			expect(await actions.edit(post({ examiner: 'VATUSA' }, admin, keyed))).toEqual({
				edited: 'TRK-9001'
			});
			expect(board.writes()).toEqual([{ [RE_INSTRUCTOR_FIELD]: { id: '102' } }]);
			expect(vatusa.calls).toEqual([]);
		});

		it('uses the saved shares while VATUSA is down', async () => {
			const { board, vatusa } = await withRecords();
			vatusa.answer('list', 'down');
			await saveShares(
				db,
				{ id: 'e1' },
				{
					known: true,
					totalSeconds: 5,
					byTeacher: new Map([
						[HI, 3],
						[SW, 2]
					])
				},
				new Date('2026-10-19T12:00:00Z')
			);

			expect(await actions.edit(post({ examiner: 'HI' }, admin, keyed))).toMatchObject(
				refused(400, OVER)
			);
			expectNoWrites(board);
		});

		it('can’t tell while VATUSA is down with nothing saved: only the teacher is refused', async () => {
			const { vatusa } = await withRecords();
			vatusa.answer('list', 500);

			expect(await actions.edit(post({ examiner: 'SW' }, admin, keyed))).toMatchObject(
				refused(400, "The examiner can't be the student's teacher.")
			);
			expect(await actions.edit(post({ examiner: 'HI' }, admin, keyed))).toEqual({
				edited: 'TRK-9001'
			});
		});

		it('can’t tell for Custom Training, records or not: only the teacher is refused', async () => {
			const { vatusa } = await withRecords({ course: 'CUSTOM' });

			expect(await actions.edit(post({ examiner: 'SW' }, admin, keyed))).toMatchObject(
				refused(400, "The examiner can't be the student's teacher.")
			);
			// HI gave 60% of the time on record, but no share is told for Custom Training.
			expect(await actions.edit(post({ examiner: 'HI' }, admin, keyed))).toEqual({
				edited: 'TRK-9001'
			});
			expect(vatusa.calls).toEqual([]);
		});
	});

	it('refuses with a 503 while identity cannot say who the examiner is', async () => {
		await addRow();
		const jira = stubBoard({ users: { [SW]: 'down', [HI]: 'down' } });

		const result = await actions.edit(post({ examiner: 'VATUSA' }));

		expect(result).toMatchObject({ status: 503 });
		expectNoWrites(jira);
	});

	it('refuses a date after today, writing nothing', async () => {
		await addRow();
		const jira = stubBoard();

		const result = await actions.edit(post({ reCompleted: '2999-01-01' }));

		expect(result).toMatchObject(refused(400, 'RE Completed must be a date no later than today.'));
		expectNoWrites(jira);
	});

	it('refuses a malformed date, writing nothing', async () => {
		await addRow();
		const jira = stubBoard();

		for (const date of ['10/01/2026', '2026-02-30', 'soon']) {
			const result = await actions.edit(post({ trainingCompleted: date }));
			expect(result).toMatchObject(
				refused(400, 'Training Completed must be a date no later than today.')
			);
		}
		expectNoWrites(jira);
	});

	it('does not refuse a future date the card already holds, posted back unchanged', async () => {
		await addRow();
		const jira = stubBoard({ fields: { [JIRA_FIELDS.reCompleted]: '2999-01-01' } });

		const result = await actions.edit(
			post({ reCompleted: '2999-01-01', trainingCompleted: '2026-10-02' })
		);
		expect(result).toEqual({ edited: 'TRK-9001' });
		expect(jira.writes()).toEqual([{ [JIRA_FIELDS.trainingCompleted]: '2026-10-02' }]);

		const moved = await actions.edit(post({ reCompleted: '2999-01-01', stage: 'In Training' }));
		expect(moved).toEqual({ edited: 'TRK-9001' });
		expect(jira.moves().map((move) => move.to)).toEqual(['In Training']);
	});

	it('does not refuse an examiner who is the teacher when the card already has them', async () => {
		await addRow({ reInstructor: 'SW' });
		const jira = stubBoard({ fields: { [RE_INSTRUCTOR_FIELD]: { value: 'SW' } } });

		const result = await actions.edit(post({ examiner: 'SW', trainingCompleted: '2026-10-02' }));

		expect(result).toEqual({ edited: 'TRK-9001' });
		expect(jira.writes()).toEqual([{ [JIRA_FIELDS.trainingCompleted]: '2026-10-02' }]);
	});

	it('still refuses a changed value when the card holds another bad one', async () => {
		await addRow();
		const jira = stubBoard({ fields: { [JIRA_FIELDS.reCompleted]: '2999-01-01' } });

		expect(await actions.edit(post({ reCompleted: '2999-02-02' }))).toMatchObject(
			refused(400, 'RE Completed must be a date no later than today.')
		);
		expect(await actions.edit(post({ examiner: 'SW', reCompleted: '2999-01-01' }))).toMatchObject(
			refused(400, "The examiner can't be the student's teacher.")
		);
		expectNoWrites(jira);
	});

	it('refuses a save that changes nothing', async () => {
		await addRow();
		const jira = stubBoard();

		const result = await actions.edit(
			post({ stage: 'Needs CATP', examiner: 'HI', trainingCompleted: '2026-10-01', removed: '' })
		);

		expect(result).toMatchObject(refused(400, 'Nothing changed.'));
		expectNoWrites(jira);
	});

	it('gives the earlier refusal in the spec’s order when two apply', async () => {
		await addRow();
		stubBoard();

		expect(
			await actions.edit(post({ examiner: 'SW', trainingCompleted: '2999-01-01' }))
		).toMatchObject(refused(400, "The examiner can't be the student's teacher."));
		expect(await actions.edit(post({ stage: 'Completed', examiner: 'SW' }))).toMatchObject(
			refused(400, 'A card is completed from the audit.')
		);
	});

	it('refuses a move to Removed without a reason, writing nothing', async () => {
		await addRow();
		const jira = stubBoard();

		const result = await actions.edit(post({ stage: 'Removed' }));

		expect(result).toMatchObject(refused(400, 'Pick a reason for removing Jo Rivera.'));
		expectNoWrites(jira);
	});

	it('refuses Roster removal posted by hand as no reason', async () => {
		await addRow();
		const jira = stubBoard();

		const result = await actions.edit(post({ stage: 'Removed', removalReason: 'roster-removal' }));

		expect(result).toMatchObject(refused(400, 'Pick a reason for removing Jo Rivera.'));
		expectNoWrites(jira);
	});

	it('asks for the reason before it checks the examiner', async () => {
		await addRow();
		stubBoard();

		expect(await actions.edit(post({ stage: 'Removed', examiner: 'SW' }))).toMatchObject(
			refused(400, 'Pick a reason for removing Jo Rivera.')
		);
	});

	// A card dragged to Removed on the board has no reason; editing its dates
	// later is not a removal.
	it('does not ask for a reason on a card already in Removed', async () => {
		await addRow({ status: 'removed' });
		const jira = stubBoard({ status: 'Removed' });

		const result = await actions.edit(post({ stage: 'Removed', removed: '2026-10-03' }));

		expect(result).toEqual({ edited: 'TRK-9001' });
		expect(jira.writes()).toEqual([{ [JIRA_FIELDS.removed]: '2026-10-03' }]);
	});

	it('refuses a stage Jira does not offer the card now, writing nothing', async () => {
		await addRow();
		const jira = stubBoard();

		const result = await actions.edit(post({ stage: 'Rating Exam' }));

		expect(result).toMatchObject(
			refused(409, "TRK-9001 can't move to Rating Exam from Needs CATP now. Reload and try again.")
		);
		expectNoWrites(jira);
	});
});

describe('/students/[cid]/enrollments/[key] ?/edit at Audit', () => {
	for (const stage of ['In Training', 'Removed', 'Rating Exam']) {
		it(`refuses a move to ${stage}, even one Jira offers, writing nothing`, async () => {
			await addRow({ status: 'certification-update' });
			const jira = stubBoard({ status: 'Audit', offers: ['In Training', 'Removed', 'Completed'] });

			const result = await actions.edit(
				post({ stage, removalReason: 'no-response', trainingCompleted: '2026-10-02' })
			);

			expect(result).toMatchObject(
				refused(409, 'This request is at Audit, so it can only be completed.')
			);
			expectNoWrites(jira);
		});
	}

	it('still saves its dates and examiner, which release a held certification', async () => {
		await addRow({ status: 'certification-update' });
		const jira = stubBoard({ status: 'Audit', offers: ['In Training', 'Completed'] });

		const result = await actions.edit(
			post({ stage: 'Audit', trainingCompleted: '2026-10-02', examiner: 'VATUSA' })
		);

		expect(result).toEqual({ edited: 'TRK-9001' });
		// The edit's own write; the read-back's passes may stamp the card after it.
		expect(jira.writes()[0]).toEqual({
			[JIRA_FIELDS.trainingCompleted]: '2026-10-02',
			[RE_INSTRUCTOR_FIELD]: { id: '102' }
		});
		expect(jira.moves()).toEqual([]);
	});
});

describe('/students/[cid]/enrollments/[key] ?/edit saves', () => {
	it('writes only the changed dates, in one call, with no move', async () => {
		await addRow();
		const jira = stubBoard();

		const result = await actions.edit(
			post({ stage: 'Needs CATP', trainingCompleted: '2026-10-02', reCompleted: '' })
		);

		expect(result).toEqual({ edited: 'TRK-9001' });
		expect(jira.writes()).toEqual([
			{ [JIRA_FIELDS.trainingCompleted]: '2026-10-02', [JIRA_FIELDS.reCompleted]: null }
		]);
		expect(jira.moves()).toEqual([]);
		expect(jira.comments()).toEqual([
			'Edited by Sam Admin: Training Completed 2026-10-01 → 2026-10-02; RE Completed 2026-10-05 → none. (through training.flyindycenter.com)'
		]);
	});

	it('edits Recommended for RE and RE Failed like the other dates', async () => {
		await addRow();
		const jira = stubBoard();

		const result = await actions.edit(
			post({ stage: 'Needs CATP', recommendedForRe: '2026-09-20', reFailed: '2026-10-03' })
		);

		expect(result).toEqual({ edited: 'TRK-9001' });
		expect(jira.writes()).toEqual([
			{ customfield_10326: '2026-09-20', customfield_10324: '2026-10-03' }
		]);
		expect(jira.comments()).toEqual([
			'Edited by Sam Admin: Recommended for RE none → 2026-09-20; RE Failed none → 2026-10-03. (through training.flyindycenter.com)'
		]);
	});

	it('moves Needs CATP → In Training by name, comments, and reads the card back', async () => {
		await addRow();
		const jira = stubBoard();

		const result = await actions.edit(post({ stage: 'In Training' }));

		expect(result).toEqual({ edited: 'TRK-9001' });
		expect(jira.writes()).toEqual([]);
		expect(jira.moves().map((move) => move.to)).toEqual(['In Training']);
		expect(jira.comments()).toEqual([
			'Edited by Sam Admin: moved Needs CATP → In Training. (through training.flyindycenter.com)'
		]);
		// The read-back brought our row into line with the card.
		const row = await db.query.enrollmentsTable.findFirst();
		expect(row?.status).toBe('in-training');
	});

	it('writes the reason with the other fields, then moves to Removed, and the comment names it', async () => {
		await addRow();
		const jira = stubBoard();

		const result = await actions.edit(
			post({ stage: 'Removed', removalReason: 'not-eligible', trainingCompleted: '2026-10-02' })
		);

		expect(result).toEqual({ edited: 'TRK-9001' });
		expect(
			jira.calls.filter((call) => call.accepted && call.method !== 'GET').map((call) => call.rest)
		).toEqual(['', '/transitions', '/comment', '']);
		expect(jira.writes()).toEqual([
			{ [JIRA_FIELDS.trainingCompleted]: '2026-10-02', customfield_10323: { id: '10182' } },
			// The removal date is stamped after the move, with the day the edit is made.
			{ [JIRA_FIELDS.removed]: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) }
		]);
		expect(jira.moves()).toEqual([{ issue: 'TRK-9001', id: '17', to: 'Removed' }]);
		expect(jira.comments()).toEqual([
			'Edited by Sam Admin: Training Completed 2026-10-01 → 2026-10-02; Removal Reason none → Not eligible; moved Needs CATP → Removed. (through training.flyindycenter.com)'
		]);
	});

	it('keeps the fields when the move fails, and says why', async () => {
		await addRow();
		const jira = stubBoard({ moveFails: true });

		const result = await actions.edit(post({ stage: 'In Training', removed: '2026-10-03' }));

		expect(result).toMatchObject(
			refused(
				409,
				'TRK-9001 can\'t move to In Training from Needs CATP now. Reload and try again. (Jira POST /issue/TRK-9001/transitions returned 400: {"errorMessages":["Transition not allowed"],"errors":{}})'
			)
		);
		expect(jira.writes()).toEqual([{ [JIRA_FIELDS.removed]: '2026-10-03' }]);
		expect(jira.comments()).toEqual([
			'Edited by Sam Admin: Removed none → 2026-10-03. (through training.flyindycenter.com)'
		]);
	});

	it('clears the examiner with null', async () => {
		await addRow();
		const jira = stubBoard();

		expect(await actions.edit(post({ examiner: '' }))).toEqual({ edited: 'TRK-9001' });

		expect(jira.writes()).toEqual([{ [RE_INSTRUCTOR_FIELD]: null }]);
		expect(jira.comments()).toEqual([
			'Edited by Sam Admin: RE Instructor HI → none. (through training.flyindycenter.com)'
		]);
	});

	it('sets the examiner by option id', async () => {
		await addRow();
		const jira = stubBoard();

		expect(await actions.edit(post({ examiner: 'VATUSA' }))).toEqual({ edited: 'TRK-9001' });

		expect(jira.writes()).toEqual([{ [RE_INSTRUCTOR_FIELD]: { id: '102' } }]);
	});

	describe('and the CID held behind the examiner', () => {
		const examiner = async () => {
			const row = (await db.query.enrollmentsTable.findFirst())!;
			return { reInstructor: row.reInstructor, reInstructorCid: row.reInstructorCid };
		};
		/** The card with no teacher, claimed by HI through the app. */
		async function claimedByHi() {
			await addRow({ teacher: null, reInstructorCid: HI });
			return stubBoard({ fields: { [TEACHER_FIELD]: null } });
		}

		it('replaces a claimed examiner with another teacher: theirs is the CID held after the read', async () => {
			await claimedByHi();

			expect(await actions.edit(post({ examiner: 'SW' }))).toEqual({ edited: 'TRK-9001' });

			expect(await examiner()).toEqual({ reInstructor: 'SW', reInstructorCid: SW });
		});

		it('replaces a claimed examiner with a value that is no teacher’s: nobody’s CID is held', async () => {
			await claimedByHi();

			expect(await actions.edit(post({ examiner: 'VATUSA' }))).toEqual({ edited: 'TRK-9001' });

			expect(await examiner()).toEqual({ reInstructor: 'VATUSA', reInstructorCid: null });
		});

		it('clears a claimed examiner: nobody’s CID is held', async () => {
			await claimedByHi();

			expect(await actions.edit(post({ examiner: '' }))).toEqual({ edited: 'TRK-9001' });

			expect(await examiner()).toEqual({ reInstructor: null, reInstructorCid: null });
		});

		it('sets an examiner on a card that had none: their CID is held', async () => {
			await addRow({ reInstructor: null });
			stubBoard({ fields: { [RE_INSTRUCTOR_FIELD]: null } });

			expect(await actions.edit(post({ examiner: 'HI' }))).toEqual({ edited: 'TRK-9001' });

			expect(await examiner()).toEqual({ reInstructor: 'HI', reInstructorCid: HI });
		});

		it('keeps the claimant’s CID through an edit that leaves the examiner alone', async () => {
			await claimedByHi();

			expect(await actions.edit(post({ removed: '2026-10-03' }))).toEqual({ edited: 'TRK-9001' });

			expect(await examiner()).toEqual({ reInstructor: 'HI', reInstructorCid: HI });
		});
	});

	it('saves a move to Audit that will be held: the warning never refuses', async () => {
		await addRow();
		const jira = stubBoard({ fields: { [JIRA_FIELDS.trainingCompleted]: null } });

		expect(await actions.edit(post({ stage: 'Audit' }))).toEqual({ edited: 'TRK-9001' });

		expect(jira.moves().map((move) => move.to)).toEqual(['Audit']);
	});

	it('says Jira isn’t set up, and writes nothing, without Jira', async () => {
		await addRow();
		const jira = stubBoard();

		const result = await actions.edit(
			post({ stage: 'In Training' }, admin, IDENTITY_ENV as unknown as Partial<Env>)
		);

		expect(result).toMatchObject({ status: 502 });
		expect(jira.calls).toEqual([]);
	});

	it("saves nothing while a teacher's initials can't be read from identity", async () => {
		await addRow();
		// Any teacher's failed lookup refuses the save, whoever the card names.
		await db
			.insert(teachersTable)
			.values({ cid: '2000009', roles: ['MTR'], joinedAt: new Date('2026-01-01T00:00:00Z') });
		const jira = stubBoard({ users: { '2000009': 500 } });

		const result = await actions.edit(post({ stage: 'In Training', examiner: 'SW' }));

		expect(result).toMatchObject(
			refused(503, "Couldn't read initials from Indy Center sign-in. Try again in a few minutes.")
		);
		expect(jira.calls).toEqual([]);
	});
});

describe('/students/[cid]/enrollments/[key] Enrollment details choices', () => {
	type LoadEvent = Parameters<typeof load>[0];
	const loaded = async () =>
		(await load({
			locals: { db, session: admin },
			params: { cid: '1000001', key: 'TRK-9001' },
			platform: { env }
		} as unknown as LoadEvent)) as Exclude<Awaited<ReturnType<typeof load>>, void>;

	it('offers the current stage and each move but Completed, and the RE Instructor options', async () => {
		await addRow();
		stubBoard();

		const data = await loaded();

		expect(data.stages).toEqual([
			{ name: 'Needs CATP', audit: false, removal: false },
			{ name: 'In Training', audit: false, removal: false },
			{ name: 'Audit', audit: true, removal: false },
			{ name: 'Removed', audit: false, removal: true }
		]);
		expect(data.examiners).toEqual([
			{ id: '100', value: 'HI' },
			{ id: '101', value: 'SW' },
			{ id: '102', value: 'VATUSA' }
		]);
	});

	it('offers only the card’s own stage at Audit, where only the audit moves it on', async () => {
		await addRow({ status: 'certification-update' });
		stubBoard({ status: 'Audit', offers: ['Completed', 'In Training', 'Removed'] });

		const data = await loaded();

		expect(data.stages).toEqual([{ name: 'Audit', audit: true, removal: false }]);
	});

	it('gives no choices when Jira is down', async () => {
		await addRow();
		stubBoard({ down: true });

		const data = await loaded();

		expect(data.card).toBeNull();
		expect(data.stages).toEqual([]);
		expect(data.examiners).toEqual([]);
		expect(data.jiraError).toEqual(
			'Couldn\'t read TRK-9001 from Jira: Jira GET /issue/TRK-9001?fields=status,customfield_10250,customfield_10254,customfield_10248,customfield_10253,customfield_10326,customfield_10324,customfield_10247,customfield_10251,customfield_10289,customfield_10288,customfield_10325,customfield_10323 returned 500: {"errorMessages":["Refused"],"errors":{}}'
		);
	});

	it('does not mark a card already in Removed as a removal', async () => {
		await addRow({ status: 'removed' });
		stubBoard({ status: 'Removed' });

		const data = await loaded();

		expect(data.stages[0]).toEqual({ name: 'Removed', audit: false, removal: false });
	});
});
