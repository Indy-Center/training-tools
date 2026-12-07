import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database } from '$lib/server/db';
import { testDb } from '$lib/server/test-db';
import { loggedRequestEvents } from '$lib/testing/activity';
import { claimExam, failExam } from '$lib/server/enrollments/completion';
import { allowExaminer } from '$lib/server/enrollments/allow-examiner';
import { clearAllowedExaminers } from '$lib/server/enrollments/examiners';
import { identityReads } from '$lib/server/teachers';
import { applyIssueMove } from '$lib/server/enrollments/status-sync';
import { TEACHER_FIELD, type JiraStatusIssue } from '$lib/server/jira/status';
import { routeFetch } from '$lib/testing/fetch';
import { TEST_ENV, formEvent, loadEvent } from '$lib/testing/event';
import { identityBeside, testSession, type Reply } from '$lib/testing/identity';
import { fakeBoard } from '$lib/testing/jira';
import { fakeLarry } from '$lib/testing/larry';
import {
	ADMIN,
	COVER,
	STUDENT,
	TEACHER,
	requestOnFile,
	seedCover,
	seedStudent,
	setRequest
} from '$lib/testing/seed';
import { fakeCms } from '$lib/testing/cms';
import { fakeVatusaRecords } from '$lib/testing/vatusa';
import { actions, load } from './+page.server';

/**
 * A training admin allowing an examiner from the request's page: who is
 * offered, the two required fields, who may, and what is kept. On the
 * in-memory D1 with identity, the CMS, the board, larry and VATUSA's records
 * faked. The request (`req-1`, card `TRK-1`) is at Rating Exam, taught by
 * Sam Teacher, who gave 25% of the training; Kim Cover, qualified as an
 * evaluator, gave 75%. Every person is made up.
 */

const NOW = new Date('2026-12-01T15:00:00Z');
const KEYED = { ...TEST_ENV, VATUSA_API_KEY: 'made-up-key' } as unknown as Partial<Env>;

let db: Database;
let board: ReturnType<typeof fakeBoard>;
let larry: ReturnType<typeof fakeLarry>;
let env: Partial<Env>;

beforeEach(async () => {
	db = testDb();
	vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
	const seeded = await seedStudent(db, { request: { status: 'rating-exam' } });
	const cover = await seedCover(db, { qualification: { level: 'evaluator' } });
	const users: Record<string, Reply> = { ...seeded.users, ...cover.users };
	larry = fakeLarry();
	env = { ...KEYED, LARRY: larry.binding } as unknown as Partial<Env>;
	board = fakeBoard({ 'TRK-1': { status: 'Rating Exam' } });
	const vatusa = fakeVatusaRecords({
		[STUDENT.cid]: [
			{ id: 1, instructor_id: Number(COVER.cid), position: 'XXX_GND', duration: '03:00:00' },
			{ id: 2, instructor_id: Number(TEACHER.cid), position: 'XXX_GND', duration: '01:00:00' }
		]
	});
	vi.stubGlobal('fetch', identityBeside(routeFetch(fakeCms(), board, vatusa), { users }).fetch);
});

const request = async () => (await requestOnFile(db))!;

/** A POST to `?/allowExaminer`, by someone holding `roles`. */
function allow(fields: Record<string, string>, roles: string[] = ['training:admin']): Promise<any> {
	return actions.allowExaminer!(
		formEvent(
			{ id: 'req-1', ...fields },
			{
				db,
				session: testSession(ADMIN, roles),
				env,
				params: { cid: STUDENT.cid, key: 'TRK-1' },
				url: 'https://training.test/students/1000100/enrollments/TRK-1?/allowExaminer'
			}
		)
	) as Promise<any>;
}

const OK = { teacher: COVER.cid, approved: 'on' };

describe('?/allowExaminer', () => {
	it('allows the teacher, keeps who and when, and notes the card', async () => {
		const result = await allow(OK);

		expect(result).toEqual({
			sheetDone: 'Kim Cover may examine Jo Rivera for this exam. It’s logged on the card.'
		});
		expect((await request()).allowedExaminers).toEqual([
			{ cid: COVER.cid, by: ADMIN.cid, at: NOW.getTime() }
		]);
		expect(board.comments('TRK-1')).toEqual([
			'Kim Cover allowed to examine by Pat Admin, who confirmed the Deputy Director Training Services approved it. (through training.flyindycenter.com)'
		]);
		// The exam's post isn't sent again, and the teacher isn't messaged.
		expect(larry.direct).toEqual([]);
		expect(board.writes('TRK-1')).toEqual([]);
		expect(board.moves()).toEqual([]);
	});

	it('logs it on the student under the admin, naming the examiner; a refusal logs nothing', async () => {
		await allow({ approved: 'on' });
		expect(await loggedRequestEvents(db)).toEqual([]);

		await allow(OK);
		await allow(OK);

		expect(await loggedRequestEvents(db)).toMatchObject([
			{
				cid: STUDENT.cid,
				event: 'exam.examiner-allowed',
				actor: ADMIN.cid,
				detail: { note: 'Kim Cover' }
			}
		]);
	});

	it('asks for a teacher, then for the confirmation', async () => {
		expect(await allow({ approved: 'on' })).toMatchObject({
			status: 400,
			data: { sheetError: 'Choose a teacher.' }
		});
		expect(await allow({ teacher: COVER.cid })).toMatchObject({
			status: 400,
			data: { sheetError: 'Confirm the approval first.' }
		});
		expect((await request()).allowedExaminers).toBeNull();
	});

	it('refuses a teacher the rule already lets examine', async () => {
		expect(await allow({ teacher: TEACHER.cid, approved: 'on' })).toMatchObject({
			status: 400,
			data: { sheetError: 'Choose a teacher.' }
		});
		expect((await request()).allowedExaminers).toBeNull();
	});

	const JUST_ALLOWED = {
		status: 409,
		data: { sheetError: "Jo Rivera's examiner was just allowed by someone else." }
	};

	it('tells the second admin allowing the same teacher that someone else just did', async () => {
		await allow(OK);
		expect(await allow(OK)).toEqual(JUST_ALLOWED);
		expect((await request()).allowedExaminers).toEqual([
			{ cid: COVER.cid, by: ADMIN.cid, at: NOW.getTime() }
		]);
		expect(board.comments('TRK-1')).toHaveLength(1);
	});

	it('allows once when two admins allow at the same moment', async () => {
		const results = await Promise.all([allow(OK), allow(OK)]);
		expect(results.filter((result) => 'sheetDone' in result)).toHaveLength(1);
		expect(results.filter((result) => 'sheetDone' in result === false)).toEqual([JUST_ALLOWED]);
		expect((await request()).allowedExaminers).toHaveLength(1);
	});

	it('refuses a write that finds the allowances changed since they were read', async () => {
		const read = await request();
		await allow(OK);
		const result = await allowExaminer(env, db, identityReads(env), read, {
			teacherCid: COVER.cid,
			confirmed: true,
			by: ADMIN,
			now: NOW
		});
		expect(result).toEqual({
			ok: false,
			status: 409,
			message: "Jo Rivera's examiner was just allowed by someone else."
		});
		expect((await request()).allowedExaminers).toHaveLength(1);
	});

	it('still says a request that left Rating Exam meanwhile is no longer there', async () => {
		const read = await request();
		await setRequest(db, { status: 'needs-catp' });
		const result = await allowExaminer(env, db, identityReads(env), read, {
			teacherCid: COVER.cid,
			confirmed: true,
			by: ADMIN,
			now: NOW
		});
		expect(result).toEqual({
			ok: false,
			status: 409,
			message: 'That request is no longer at Rating Exam. Reload the page.'
		});
	});

	it('is refused to staff who only manage students, to teachers and to everyone else, writing nothing', async () => {
		for (const roles of [['training:students:manage'], ['training:certifications:edit'], []]) {
			expect(await allow(OK, roles)).toEqual({
				status: 403,
				data: { sheetError: 'Only a training admin can allow an examiner.' }
			});
		}
		expect((await request()).allowedExaminers).toBeNull();
		expect(board.comments('TRK-1')).toEqual([]);
	});

	it('is refused at any other stage, and at Audit, writing nothing', async () => {
		await setRequest(db, { status: 'in-training' });
		expect(await allow(OK)).toEqual({
			status: 409,
			data: { sheetError: 'Allow an examiner is for a request at Rating Exam.' }
		});
		await setRequest(db, { status: 'certification-update' });
		expect(await allow(OK)).toEqual({
			status: 409,
			data: { sheetError: 'This request is at Audit, so it can only be completed.' }
		});
		expect((await request()).allowedExaminers).toBeNull();
	});
});

/** The page as someone holding `roles` loads it. */
async function loadAs(roles: string[] = ['training:admin']): Promise<any> {
	return load(
		loadEvent({
			db,
			session: testSession(ADMIN, roles),
			env,
			params: { cid: STUDENT.cid, key: 'TRK-1' }
		})
	);
}

describe('the request page: allowing an examiner', () => {
	it('offers a training admin the teachers refused now, and who is allowed already', async () => {
		expect((await loadAs()).allow).toEqual({
			choices: [{ cid: COVER.cid, name: 'Kim Cover' }],
			allowed: []
		});

		await allow(OK);

		expect((await loadAs()).allow).toEqual({
			choices: [],
			allowed: [{ cid: COVER.cid, name: 'Kim Cover', at: NOW }]
		});
	});

	it('offers nobody else, and nothing off the exam stage', async () => {
		expect((await loadAs(['training:students:manage'])).allow).toBeNull();
		await setRequest(db, { status: 'in-training' });
		expect((await loadAs()).allow).toBeNull();
	});

	it('is gone after a failed exam: back at Rating Exam, the teacher is refused over 40% again', async () => {
		const cover = {
			kind: 'teacher' as const,
			cid: COVER.cid,
			initials: COVER.initials,
			name: 'Kim Cover'
		};
		const card = (status: string): JiraStatusIssue => ({
			key: 'TRK-1',
			fields: { status: { name: status }, [TEACHER_FIELD]: { value: TEACHER.initials } }
		});
		await allow(OK);
		await setRequest(db, { reInstructor: COVER.initials });

		expect(await failExam(db, env, await request(), cover)).toEqual({ ok: true });
		await applyIssueMove(db, card('Needs CATP'), null, NOW);
		expect((await request()).allowedExaminers).toBeNull();

		await applyIssueMove(db, card('Rating Exam'), null, NOW);
		const retake = await request();
		expect(retake.status).toBe('rating-exam');
		expect(await claimExam(db, env, retake, cover)).toEqual({
			ok: false,
			message: "You gave 75% of their training, so you can't examine.",
			refused: true
		});
	});

	it('forgets the allowance once cleared', async () => {
		await allow(OK);
		await clearAllowedExaminers(db, 'req-1');
		expect((await loadAs()).allow.allowed).toEqual([]);
	});
});
