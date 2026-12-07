import { beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import type { Database } from '$lib/server/db';
import { JIRA_FIELDS } from '$lib/server/jira/fields';
import { testDb } from '$lib/server/test-db';
import { loggedRequestEvents } from '$lib/testing/activity';
import { enrollmentsTable, type InsertEnrollment } from '$lib/db/schema/enrollments';
import { teacherQualificationsTable, teachersTable } from '$lib/db/schema/teachers';
import { RE_INSTRUCTOR_FIELD } from '$lib/server/jira/status';
import { formEvent, loadEvent, TEST_ENV } from '$lib/testing/event';
import { routeFetch } from '$lib/testing/fetch';
import { identityBeside, testSession, usersWithInitials, type Reply } from '$lib/testing/identity';
import { fakeCms } from '$lib/testing/cms';
import { fakeBoard } from '$lib/testing/jira';
import { describeNamedActions } from '$lib/testing/named-actions';
import { fakeLarry } from '$lib/testing/larry';
import { rosterMember } from '$lib/testing/seed';
import { rosterMembersTable } from '$lib/db/schema/roster';
import { fakeVatusaRecords } from '$lib/testing/vatusa';
import { saveShares } from '$lib/server/enrollments/training-share';
import { actions, load } from './+page.server';

describeNamedActions('/teach', actions, [
	'changeNext',
	'claimExam',
	'completeExam',
	'completeTraining',
	'failExam',
	'releaseExam',
	'updateProfile'
]);

let db: Database;

/** Identity's answer for each teacher: their initials, until a test says otherwise. */
let users: Record<string, Reply>;

beforeEach(async () => {
	db = testDb();
	await db.insert(teachersTable).values([
		{ cid: '1000001', roles: ['INS'] },
		{ cid: '1000002', roles: ['MTR'] }
	]);
	users = usersWithInitials({ '1000001': 'ST', '1000002': 'OT', '1000003': 'XX' });
	// Until `fakeTrk()` puts TRK beside it.
	vi.stubGlobal('fetch', identityBeside(routeFetch(), { users }).fetch);
});

async function addRequest(overrides: Partial<InsertEnrollment> = {}) {
	await db.insert(enrollmentsTable).values({
		id: 'req-1',
		cid: '1000100',
		course: 'S-GC',
		status: 'in-training',
		teacher: 'ST',
		submittedName: 'Jo Rivera',
		jiraIssueKey: 'TRK-1',
		...overrides
	});
}

/** TRK holding the request's card at `status`, offering a move to each of three statuses. */
function fakeTrk(status = 'In Training') {
	const trk = fakeBoard(
		{ 'TRK-1': { status } },
		{
			transitions: [
				{ id: '1', name: 'To Rating Exam', to: { id: '1', name: 'Rating Exam' } },
				{ id: '2', name: 'To Audit', to: { id: '2', name: 'Audit' } },
				{ id: '3', name: 'To Needs CATP', to: { id: '3', name: 'Needs CATP' } }
			]
		}
	);
	vi.stubGlobal('fetch', identityBeside(routeFetch(trk), { users }).fetch);
	return trk;
}

/** Make these teachers evaluators on S-GC, or give them `level`. */
async function qualify(cids: string[], level: 'teacher' | 'evaluator' = 'evaluator') {
	await db
		.insert(teacherQualificationsTable)
		.values(
			cids.map((cid) => ({ id: `q-${cid}`, cid, code: 'S-GC', level, basis: 'manual' }) as const)
		);
}

describe('/teach load: how to reach a student at the rating exam', () => {
	type Exam = { enrollmentId: string; notificationPreference: string | null };

	async function examFor(cid: string): Promise<Exam | undefined> {
		const data = (await load(loadEvent({ db, session: testSession({ cid }) }))) as unknown as {
			exams: Exam[];
		};
		return data.exams.find((exam) => exam.enrollmentId === 'req-1');
	}

	beforeEach(async () => {
		await qualify(['1000001', '1000002']);
		await addRequest({
			status: 'rating-exam',
			teacher: 'XX',
			reInstructor: 'OT',
			notificationPreference: 'discord'
		});
	});

	it('gives it to the examiner on the card', async () => {
		expect(await examFor('1000002')).toMatchObject({ notificationPreference: 'discord' });
	});

	it('gives an evaluator who could claim it the row without it', async () => {
		await db.update(enrollmentsTable).set({ reInstructor: null });
		expect(await examFor('1000001')).toMatchObject({ notificationPreference: null });
	});
});

describe('/teach ?/failExam keeps Training Completed', () => {
	it('moves to Needs CATP and comments, writing no field to the card', async () => {
		await qualify(['1000002']);
		await addRequest({ status: 'rating-exam', reInstructor: 'OT' });
		const trk = fakeTrk('Rating Exam');
		// The card can't be read, so the move stamps nothing (RE Failed, RE Attempts) either.
		trk.fail((call) => call.method === 'GET' && call.rest === '', 404);

		await actions.failExam(post('1000002', { id: 'req-1' }));

		expect(trk.moves()).toEqual([{ issue: 'TRK-1', id: '3', to: 'Needs CATP' }]);
		expect(trk.comments()).toHaveLength(1);
		const puts = trk.calls.filter((call) => call.method === 'PUT');
		expect(JSON.stringify(puts)).not.toContain(JIRA_FIELDS.trainingCompleted);
		expect(puts).toEqual([]);
	});
});

/** A POST to `?/completeTraining` by the teacher with this CID. */
function post(cid: string, fields: Record<string, string>) {
	return formEvent<Parameters<typeof actions.completeTraining>[0]>(fields, {
		db,
		session: testSession({ cid, name: 'Sam Teacher' }),
		url: 'https://training.test/teach?/completeTraining'
	});
}

describe('/teach ?/completeTraining', () => {
	it('lets the teacher on the card end the training, saying no report was filed', async () => {
		await addRequest();
		const trk = fakeTrk();

		const result = await actions.completeTraining(post('1000001', { id: 'req-1' }));

		expect(result).toEqual({ flowDone: 'Training marked complete for Jo Rivera.' });
		expect(trk.moves()).toHaveLength(1);
		expect(trk.comments()).toEqual([
			'Training marked complete by Sam Teacher on /teach; no training report filed through the app. (through training.flyindycenter.com)'
		]);
	});

	it("refuses with a 503 while another teacher's initials can't be read, before anything else", async () => {
		await addRequest();
		users['1000002'] = 500;
		const trk = fakeTrk();

		const result = await actions.completeTraining(post('1000001', { id: 'req-1' }));

		expect(result).toMatchObject({
			status: 503,
			data: {
				flowError: "Couldn't read initials from Indy Center sign-in. Try again in a few minutes."
			}
		});
		expect(trk.calls).toEqual([]);
		const [row] = await db.select().from(enrollmentsTable);
		expect(row.status).toBe('in-training');
	});

	it('gives the 503 before saying the request is gone', async () => {
		users['1000001'] = 'down';
		fakeTrk();

		const result = await actions.completeTraining(post('1000001', { id: 'nothing' }));

		expect(result).toMatchObject({ status: 503 });
	});

	// No CID held behind the name: initials decide.
	it('takes a card naming a shared pair as the older teacher’s, not the newer one’s', async () => {
		// 1000003 joined later and holds ST too: the pair stays with 1000001.
		await db
			.insert(teachersTable)
			.values({ cid: '1000003', roles: ['MTR'], joinedAt: new Date('2030-01-01T00:00:00Z') });
		users['1000003'] = usersWithInitials({ '1000003': 'ST' })['1000003'];
		await addRequest();
		const trk = fakeTrk();

		const newer = await actions.completeTraining(post('1000003', { id: 'req-1' }));
		expect(newer).toMatchObject({ status: 403 });
		expect(trk.calls).toEqual([]);

		const older = await actions.completeTraining(post('1000001', { id: 'req-1' }));
		expect(older).toEqual({ flowDone: 'Training marked complete for Jo Rivera.' });
	});

	it('refuses another teacher, and leaves the card alone', async () => {
		await addRequest();
		const trk = fakeTrk();

		const result = await actions.completeTraining(post('1000002', { id: 'req-1' }));

		expect(result).toMatchObject({
			status: 403,
			data: {
				flowError: 'That is not yours to do, or it has already been done. Reload the page.'
			}
		});
		expect(trk.calls).toEqual([]);
	});

	it('refuses a card already at Rating Exam', async () => {
		await addRequest({ status: 'rating-exam' });
		const trk = fakeTrk();

		const result = await actions.completeTraining(post('1000001', { id: 'req-1' }));

		expect(result).toMatchObject({
			status: 403,
			data: {
				flowError: 'That is not yours to do, or it has already been done. Reload the page.'
			}
		});
		expect(trk.calls).toEqual([]);
	});

	it('refuses Custom Training sent without a choice', async () => {
		await addRequest({ course: 'CUSTOM' });
		const trk = fakeTrk();

		const result = await actions.completeTraining(post('1000001', { id: 'req-1' }));

		expect(result).toMatchObject({
			status: 502,
			data: { flowError: 'Choose whether this training ends in a rating exam.' }
		});
		expect(trk.calls).toEqual([]);
	});

	it('refuses another teacher before judging the choice they sent', async () => {
		await addRequest({ course: 'CUSTOM' });
		const trk = fakeTrk();

		const result = await actions.completeTraining(
			post('1000002', { id: 'req-1', next: 'nowhere' })
		);

		expect(result).toMatchObject({
			status: 403,
			data: {
				flowError: 'That is not yours to do, or it has already been done. Reload the page.'
			}
		});
		expect(trk.calls).toEqual([]);
	});

	it('moves Custom Training where the teacher chose', async () => {
		await addRequest({ course: 'CUSTOM' });
		const trk = fakeTrk();

		const result = await actions.completeTraining(
			post('1000001', { id: 'req-1', next: 'certification-update' })
		);

		expect(result).toEqual({ flowDone: 'Training marked complete for Jo Rivera.' });
		expect(trk.moves()).toEqual([{ issue: 'TRK-1', id: '2', to: 'Audit' }]);
	});
});

describe('/teach ?/completeTraining for a student who may already hold the rating', () => {
	const onRoster = (member: Partial<ReturnType<typeof rosterMember>>) =>
		db.insert(rosterMembersTable).values(rosterMember({ cid: '1000100', ...member }));

	it('moves an S1 on S-GC straight to Audit, writing no RE field', async () => {
		await addRequest();
		await onRoster({ rating: 2, ratingShort: 'S1' });
		const trk = fakeTrk();

		const result = await actions.completeTraining(post('1000001', { id: 'req-1' }));

		expect(result).toEqual({ flowDone: 'Training marked complete for Jo Rivera.' });
		expect(trk.moves()).toEqual([{ issue: 'TRK-1', id: '2', to: 'Audit' }]);
		const written = trk.writes().flatMap((fields) => Object.keys(fields));
		// At Audit the certification is applied at once: nothing held it for an exam.
		expect(written).toEqual([JIRA_FIELDS.trainingCompleted, JIRA_FIELDS.certificateUpdated]);
	});

	it('moves an OBS on S-GC to Rating Exam', async () => {
		await addRequest();
		await onRoster({ rating: 1, ratingShort: 'OBS' });
		const trk = fakeTrk();

		await actions.completeTraining(post('1000001', { id: 'req-1' }));

		expect(trk.moves()).toEqual([{ issue: 'TRK-1', id: '1', to: 'Rating Exam' }]);
	});

	it('moves a student no longer on the active roster to Rating Exam', async () => {
		await addRequest();
		await onRoster({ rating: 2, ratingShort: 'S1', removedAt: new Date('2026-11-01T00:00:00Z') });
		const trk = fakeTrk();

		await actions.completeTraining(post('1000001', { id: 'req-1' }));

		expect(trk.moves()).toEqual([{ issue: 'TRK-1', id: '1', to: 'Rating Exam' }]);
	});

	it('refuses a rating exam posted for a holder, and leaves the card alone', async () => {
		await addRequest();
		await onRoster({ rating: 3, ratingShort: 'S2' });
		const trk = fakeTrk();

		const result = await actions.completeTraining(
			post('1000001', { id: 'req-1', next: 'rating-exam' })
		);

		expect(result).toMatchObject({
			status: 400,
			data: {
				flowError:
					'They already hold the rating this course examines for, so there is no rating exam.'
			}
		});
		expect(trk.calls).toEqual([]);
	});
});

describe('/teach ?/completeTraining for a gradesheet student', () => {
	/** A request on gradesheets with edition x-gc-v1 kept: X-GC-1 and X-GC-2 to pass, then the exam. */
	const onGradesheets = (overrides: Partial<InsertEnrollment> = {}) =>
		addRequest({ editionId: 'x-gc-v1', editionNumber: 1, ...overrides });

	/** TRK and the CMS beside identity. */
	function fakeServices() {
		const trk = fakeBoard(
			{ 'TRK-1': { status: 'In Training' } },
			{ transitions: [{ id: '1', name: 'To Rating Exam', to: { id: '1', name: 'Rating Exam' } }] }
		);
		const cms = fakeCms();
		vi.stubGlobal('fetch', identityBeside(routeFetch(trk, cms), { users }).fetch);
		return { trk, cms };
	}

	it('refuses while a lesson plan is still to pass, and leaves the card alone', async () => {
		await onGradesheets({ lessonPasses: { 'plan-x-gc-1': 'sheet-1' } });
		const { trk } = fakeServices();

		const result = await actions.completeTraining(post('1000001', { id: 'req-1' }));

		expect(result).toMatchObject({ status: 400, data: { flowError: 'Still to pass: X-GC-2.' } });
		expect(trk.calls).toEqual([]);
	});

	it('names every plan still to pass, in the course’s order, the exam never', async () => {
		await onGradesheets();
		const { trk } = fakeServices();

		const result = await actions.completeTraining(post('1000001', { id: 'req-1' }));

		expect(result).toMatchObject({
			status: 400,
			data: { flowError: 'Still to pass: X-GC-1, X-GC-2.' }
		});
		expect(trk.calls).toEqual([]);
	});

	it('moves the card once every lesson plan is passed', async () => {
		await onGradesheets({ lessonPasses: { 'plan-x-gc-1': 'sheet-1', 'plan-x-gc-2': 'sheet-2' } });
		const { trk } = fakeServices();

		const result = await actions.completeTraining(post('1000001', { id: 'req-1' }));

		expect(result).toEqual({ flowDone: 'Training marked complete for Jo Rivera.' });
		expect(trk.moves()).toEqual([{ issue: 'TRK-1', id: '1', to: 'Rating Exam' }]);
	});

	it('counts the plans placing credited as passed, so the course can end', async () => {
		await onGradesheets({
			creditedPlanIds: ['plan-x-gc-1'],
			lessonPasses: { 'plan-x-gc-2': 'sheet-2' }
		});
		const { trk } = fakeServices();

		const result = await actions.completeTraining(post('1000001', { id: 'req-1' }));

		expect(result).toEqual({ flowDone: 'Training marked complete for Jo Rivera.' });
		expect(trk.moves()).toEqual([{ issue: 'TRK-1', id: '1', to: 'Rating Exam' }]);
	});

	it('still names a plan neither passed nor credited', async () => {
		await onGradesheets({ creditedPlanIds: ['plan-x-gc-1'] });
		const { trk } = fakeServices();

		const result = await actions.completeTraining(post('1000001', { id: 'req-1' }));

		expect(result).toMatchObject({ status: 400, data: { flowError: 'Still to pass: X-GC-2.' } });
		expect(trk.calls).toEqual([]);
	});

	it('refuses a cover as not theirs before saying what is still to pass', async () => {
		await onGradesheets({ lessonPasses: { 'plan-x-gc-1': 'sheet-1' } });
		const { trk, cms } = fakeServices();

		const result = await actions.completeTraining(post('1000002', { id: 'req-1' }));

		expect(result).toMatchObject({ status: 403, data: { flowError: NOT_YOURS } });
		expect(trk.calls).toEqual([]);
		expect(cms.calls).toEqual([]);
	});

	it('holds a student whose gradesheets ended (after Needs CATP) to the rules as before', async () => {
		await onGradesheets({ gradesheetsEndedOn: '2026-11-20' });
		const { trk, cms } = fakeServices();

		const result = await actions.completeTraining(post('1000001', { id: 'req-1' }));

		expect(result).toEqual({ flowDone: 'Training marked complete for Jo Rivera.' });
		expect(trk.moves()).toHaveLength(1);
		expect(cms.calls).toEqual([]);
	});

	it('refuses while the edition can’t be read, and leaves the card alone', async () => {
		await onGradesheets({ lessonPasses: { 'plan-x-gc-1': 'sheet-1', 'plan-x-gc-2': 'sheet-2' } });
		const { trk, cms } = fakeServices();
		cms.fail('down');

		const result = await actions.completeTraining(post('1000001', { id: 'req-1' }));

		expect(result).toMatchObject({
			status: 503,
			data: { flowError: "The CMS can't be read right now. Try again." }
		});
		expect(trk.calls).toEqual([]);
	});
});

const NOT_YOURS = 'That is not yours to do, or it has already been done. Reload the page.';

describe.each([
	{
		action: 'completeExam' as const,
		done: 'Rating exam marked complete for Jo Rivera.',
		moveId: '2',
		comment:
			'Rating exam marked passed by Sam Teacher on /teach; no training report filed through the app. (through training.flyindycenter.com)'
	},
	{
		action: 'failExam' as const,
		done: 'Rating exam marked not passed for Jo Rivera.',
		moveId: '3',
		comment:
			'Rating exam marked not passed by Sam Teacher on /teach; no training report filed through the app. (through training.flyindycenter.com)'
	}
])('/teach ?/$action', ({ action, done, moveId, comment }) => {
	const run = (cid: string) => actions[action](post(cid, { id: 'req-1' }));

	beforeEach(async () => {
		await db.insert(teachersTable).values({ cid: '1000003', roles: ['INS'] });
		await qualify(['1000001', '1000002', '1000003']);
	});

	it('lets the examiner on the card record it, saying no report was filed', async () => {
		await addRequest({ status: 'rating-exam', reInstructor: 'OT' });
		const trk = fakeTrk('Rating Exam');

		const result = await run('1000002');

		expect(result).toEqual({ flowDone: done });
		expect(trk.comments()).toEqual([comment]);
		expect(trk.moves().map((move) => move.id)).toEqual([moveId]);
	});

	it('refuses the teacher on the card, even when put there as examiner', async () => {
		await addRequest({ status: 'rating-exam', reInstructor: 'ST' });
		const trk = fakeTrk();

		expect(await run('1000001')).toMatchObject({ status: 403, data: { flowError: NOT_YOURS } });
		expect(trk.calls).toEqual([]);
	});

	it('refuses another evaluator', async () => {
		await addRequest({ status: 'rating-exam', reInstructor: 'OT' });
		const trk = fakeTrk();

		expect(await run('1000003')).toMatchObject({ status: 403, data: { flowError: NOT_YOURS } });
		expect(trk.calls).toEqual([]);
	});

	it('refuses a card not at Rating Exam', async () => {
		await addRequest({ status: 'in-training', reInstructor: 'OT' });
		const trk = fakeTrk();

		expect(await run('1000002')).toMatchObject({ status: 403, data: { flowError: NOT_YOURS } });
		expect(trk.calls).toEqual([]);
	});
});

describe('/teach stamps the card with today', () => {
	// 03:00 Zulu on the 22nd is still the 21st at the facility.
	beforeEach(() => {
		vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-22T03:00:00Z') });
	});

	it('dates Training Completed today when the teacher marks training complete', async () => {
		await addRequest();
		const trk = fakeTrk();

		await actions.completeTraining(post('1000001', { id: 'req-1' }));

		expect(trk.writes('TRK-1')[0]).toEqual({ [JIRA_FIELDS.trainingCompleted]: '2026-11-21' });
	});

	it('dates RE Completed today when the examiner marks it passed', async () => {
		await qualify(['1000002']);
		await addRequest({ status: 'rating-exam', reInstructor: 'OT' });
		const trk = fakeTrk('Rating Exam');

		await actions.completeExam(post('1000002', { id: 'req-1' }));

		expect(trk.writes('TRK-1')[0]).toEqual({ [JIRA_FIELDS.reCompleted]: '2026-11-21' });
	});
});

describe('/teach ?/claimExam', () => {
	const run = (cid: string) => actions.claimExam(post(cid, { id: 'req-1' }));

	beforeEach(async () => {
		await db.insert(teachersTable).values({ cid: '1000003', roles: ['INS'] });
		// OT and ST examine S-GC; XX only teaches it.
		await db.insert(teacherQualificationsTable).values([
			{ id: 'q-ot', cid: '1000002', code: 'S-GC', level: 'evaluator', basis: 'manual' },
			{ id: 'q-st', cid: '1000001', code: 'S-GC', level: 'evaluator', basis: 'manual' },
			{ id: 'q-xx', cid: '1000003', code: 'S-GC', level: 'teacher', basis: 'manual' }
		]);
	});

	/** TRK at Rating Exam, its RE Instructor offering OT, ST and XX. */
	function examBoard(fields: Record<string, unknown> = {}) {
		const trk = fakeBoard(
			{ 'TRK-1': { status: 'Rating Exam', fields } },
			{ options: { [RE_INSTRUCTOR_FIELD]: ['OT', 'ST', 'XX'] } }
		);
		vi.stubGlobal('fetch', identityBeside(routeFetch(trk), { users }).fetch);
		return trk;
	}

	it('puts an evaluator on the card as its examiner', async () => {
		await addRequest({ status: 'rating-exam' });
		const trk = examBoard();

		const result = await run('1000002');

		expect(result).toEqual({ flowDone: 'Exam claimed for Jo Rivera.' });
		expect(trk.writes('TRK-1')[0]).toEqual({ [RE_INSTRUCTOR_FIELD]: { id: '100' } });
		expect(trk.comments()).toEqual([
			'Rating exam claimed by Sam Teacher. (through training.flyindycenter.com)'
		]);
	});

	// The exam's own rows: what else the read-back found on the made-up card is not these tests'.
	const logged = async () =>
		(await loggedRequestEvents(db)).filter((row) => row.event.startsWith('exam.'));

	it('logs one row on the student, under the examiner, naming the course and card', async () => {
		await addRequest({ status: 'rating-exam' });
		examBoard();

		await run('1000002');

		expect(await logged()).toMatchObject([
			{
				cid: '1000100',
				event: 'exam.claimed',
				actor: '1000002',
				detail: { note: 'S-GC, card TRK-1' }
			}
		]);
	});

	it('logs nothing for a claim that is refused or that Jira will not take', async () => {
		await addRequest({ status: 'rating-exam' });
		const trk = examBoard();

		expect(await run('1000001')).toMatchObject({ status: 403 });
		trk.fail((call) => call.method === 'PUT', 400);
		expect(await run('1000002')).toMatchObject({ status: 502 });
		expect(await logged()).toEqual([]);
	});

	const held = async () =>
		(await db.query.enrollmentsTable.findFirst({ where: eq(enrollmentsTable.id, 'req-1') }))!
			.reInstructorCid;

	it('holds the claiming examiner’s CID behind the name on the card', async () => {
		await addRequest({ status: 'rating-exam' });
		examBoard();

		await run('1000002');

		expect(await held()).toBe('1000002');
	});

	// The read-back resolves the name already on the card to the one teacher who holds it.
	it('does not hold the claimant’s CID for a claim the card refuses as already taken', async () => {
		await addRequest({ status: 'rating-exam' });
		examBoard({ [RE_INSTRUCTOR_FIELD]: { value: 'XX' } });

		expect(await run('1000002')).toMatchObject({ status: 502 });
		expect(await held()).toBe('1000003');
	});

	it('holds nobody’s CID when Jira won’t take the claim', async () => {
		await addRequest({ status: 'rating-exam' });
		const trk = examBoard();
		trk.fail((call) => call.method === 'PUT', 400);

		expect(await run('1000002')).toMatchObject({ status: 502 });
		expect(await held()).toBeNull();
	});

	it("refuses the student's own teacher, though they examine the course", async () => {
		await addRequest({ status: 'rating-exam' });
		const trk = examBoard();

		expect(await run('1000001')).toMatchObject({ status: 403, data: { flowError: NOT_YOURS } });
		expect(trk.calls).toEqual([]);
	});

	describe('two evaluators claiming at once', () => {
		beforeEach(async () => {
			// XX's student, so OT and ST may both examine.
			await addRequest({ status: 'rating-exam', teacher: 'XX' });
		});

		/** TRK with a Discord beside it, and what the claims left behind. */
		function racing(onCall?: NonNullable<Parameters<typeof fakeBoard>[1]>['onCall']) {
			const trk = fakeBoard(
				{ 'TRK-1': { status: 'Rating Exam' } },
				{ options: { [RE_INSTRUCTOR_FIELD]: ['OT', 'ST', 'XX'] }, onCall }
			);
			vi.stubGlobal('fetch', identityBeside(routeFetch(trk), { users }).fetch);
			const larry = fakeLarry();
			const claim = (cid: string) => {
				const event = post(cid, { id: 'req-1' });
				const env = { ...TEST_ENV, LARRY: larry.binding } as unknown as Partial<Env>;
				return actions.claimExam({ ...event, platform: { env } } as typeof event);
			};
			return { trk, larry, claim };
		}

		const REFUSED = { status: 403, data: { flowError: NOT_YOURS } };
		const names = (trk: ReturnType<typeof fakeBoard>) =>
			trk.writes('TRK-1').filter((fields) => RE_INSTRUCTOR_FIELD in fields);

		it('refuses the claim whose read of the card went stale, and leaves the card to the other', async () => {
			let second: Promise<unknown> | undefined;
			// ST has read the card as unclaimed; OT claims it whole before ST writes.
			const { trk, larry, claim } = racing(async (call) => {
				if (second || call.rest !== '/editmeta') return;
				second = Promise.resolve(claim('1000002'));
				await second;
			});

			expect(await claim('1000001')).toMatchObject(REFUSED);

			expect(await second).toEqual({ flowDone: 'Exam claimed for Jo Rivera.' });
			expect(names(trk)).toEqual([{ [RE_INSTRUCTOR_FIELD]: { id: '100' } }]);
			expect(trk.card('TRK-1')?.fields[RE_INSTRUCTOR_FIELD]).toMatchObject({ value: 'OT' });
			expect(trk.comments()).toEqual([
				'Rating exam claimed by Sam Teacher. (through training.flyindycenter.com)'
			]);
			expect(await logged()).toMatchObject([{ event: 'exam.claimed', actor: '1000002' }]);
			expect(await held()).toBe('1000002');
			// One exam post, edited once: it names the winner.
			expect(larry.channel).toHaveLength(1);
			expect(larry.edits).toHaveLength(1);
			expect(JSON.stringify(larry.edits[0])).toContain('Claimed by OT');
			expect(larry.direct).toEqual([]);
		});

		it('lets exactly one of two claims started together through', async () => {
			const { trk, claim } = racing();

			const answers = await Promise.all([claim('1000001'), claim('1000002')]);

			const won = answers.filter((answer) => 'flowDone' in (answer as object));
			expect(won).toEqual([{ flowDone: 'Exam claimed for Jo Rivera.' }]);
			expect(answers.filter((answer) => answer !== won[0])).toMatchObject([REFUSED]);
			expect(names(trk)).toHaveLength(1);
			expect(trk.comments()).toHaveLength(1);
			expect(await logged()).toHaveLength(1);
		});
	});

	// As it always has: leave is not asked of a claim.
	it('lets a teacher on leave who examines the course claim it', async () => {
		await addRequest({ status: 'rating-exam' });
		await db.update(teachersTable).set({ status: 'loa' }).where(eq(teachersTable.cid, '1000002'));
		const trk = examBoard();

		expect(await run('1000002')).toEqual({ flowDone: 'Exam claimed for Jo Rivera.' });
		expect(trk.writes('TRK-1')[0]).toEqual({ [RE_INSTRUCTOR_FIELD]: { id: '100' } });
	});

	it('refuses the student’s teacher when the card names them by CID', async () => {
		await addRequest({ status: 'rating-exam', teacher: '1000002' });
		const trk = examBoard();

		expect(await run('1000002')).toMatchObject({ status: 403, data: { flowError: NOT_YOURS } });
		expect(trk.calls).toEqual([]);
	});

	it('refuses a teacher who does not examine the course', async () => {
		await addRequest({ status: 'rating-exam' });
		const trk = examBoard();

		expect(await run('1000003')).toMatchObject({ status: 403, data: { flowError: NOT_YOURS } });
		expect(trk.calls).toEqual([]);
	});

	it('refuses a card not at Rating Exam', async () => {
		await addRequest({ status: 'in-training' });
		const trk = examBoard();

		expect(await run('1000002')).toMatchObject({ status: 403, data: { flowError: NOT_YOURS } });
		expect(trk.calls).toEqual([]);
	});

	it('says who has it when the card is already claimed, before saying it is not theirs', async () => {
		await addRequest({ status: 'rating-exam', reInstructor: 'XX' });
		const trk = examBoard({ [RE_INSTRUCTOR_FIELD]: { value: 'XX' } });

		expect(await run('1000002')).toMatchObject({
			status: 502,
			data: { flowError: 'This exam has already been claimed by XX.' }
		});
		expect(trk.writes()).toEqual([]);
	});

	it('refuses an exam our row says is claimed, though the card names nobody', async () => {
		await addRequest({ status: 'rating-exam', reInstructor: 'XX' });
		const trk = examBoard();

		expect(await run('1000002')).toMatchObject({ status: 403, data: { flowError: NOT_YOURS } });
		expect(trk.writes()).toEqual([]);
		expect(trk.comments()).toEqual([]);
	});
});

describe('/teach ?/releaseExam', () => {
	const REASON = 'Made-up reason: away for two weeks.';
	const NOTE = (name: string) =>
		`Rating exam claim released by ${name}: ${REASON}. (through training.flyindycenter.com)`;

	/** A POST to `?/releaseExam` by `cid`, with `roles`. */
	function release(cid: string, reason = REASON, roles: string[] = []) {
		const event = post(cid, { id: 'req-1', reason });
		event.locals.session = testSession({ cid, name: 'Sam Teacher' }, roles);
		return actions.releaseExam(event);
	}

	/** TRK at `status`, its RE Instructor reading `examiner`. */
	function examBoard(examiner: string | null, status = 'Rating Exam') {
		const fields = examiner ? { [RE_INSTRUCTOR_FIELD]: { value: examiner } } : {};
		const trk = fakeBoard(
			{ 'TRK-1': { status, fields } },
			{ options: { [RE_INSTRUCTOR_FIELD]: ['OT', 'ST', 'XX'] } }
		);
		vi.stubGlobal('fetch', identityBeside(routeFetch(trk), { users }).fetch);
		return trk;
	}

	const row = async () =>
		(await db.query.enrollmentsTable.findFirst({ where: eq(enrollmentsTable.id, 'req-1') }))!;

	beforeEach(async () => {
		await db.insert(teachersTable).values({ cid: '1000003', roles: ['INS'] });
		await db.insert(teacherQualificationsTable).values([
			{ id: 'q-ot', cid: '1000002', code: 'S-GC', level: 'evaluator', basis: 'manual' },
			{ id: 'q-xx', cid: '1000003', code: 'S-GC', level: 'evaluator', basis: 'manual' }
		]);
	});

	it('lets the examiner release it: the card’s examiner cleared, the reason in its note', async () => {
		await addRequest({ status: 'rating-exam', reInstructor: 'OT' });
		const trk = examBoard('OT');

		expect(await release('1000002')).toEqual({ flowDone: 'Exam released for Jo Rivera.' });
		expect(trk.writes('TRK-1')).toEqual([{ [RE_INSTRUCTOR_FIELD]: null }]);
		expect(trk.comments()).toEqual([NOTE('Sam Teacher')]);
		expect(trk.moves()).toEqual([]);
		// Read back: nobody holds it now, and the student is still at Rating Exam.
		expect(await row()).toMatchObject({ reInstructor: null, status: 'rating-exam' });
	});

	it.each([
		['the examiner', '1000002', []],
		['a training admin', '3000009', ['training:admin']]
	])('clears the held examiner’s CID when %s releases it', async (_, cid, roles) => {
		await addRequest({ status: 'rating-exam', reInstructor: 'OT', reInstructorCid: '1000002' });
		examBoard('OT');

		expect(await release(cid, REASON, roles)).toEqual({ flowDone: 'Exam released for Jo Rivera.' });
		expect(await row()).toMatchObject({ reInstructor: null, reInstructorCid: null });
	});

	it('keeps the held CID when Jira won’t take the release', async () => {
		await addRequest({ status: 'rating-exam', reInstructor: 'OT', reInstructorCid: '1000002' });
		const trk = examBoard('OT');
		trk.fail((call) => call.method === 'PUT', 400);

		expect(await release('1000002')).toMatchObject({ status: 502 });
		expect(await row()).toMatchObject({ reInstructor: 'OT', reInstructorCid: '1000002' });
	});

	// The exam's own rows: what else the read-back found on the made-up card is not these tests'.
	const logged = async () =>
		(await loggedRequestEvents(db)).filter((row) => row.event.startsWith('exam.'));

	it('logs one row on the student with the reason, the examiner as actor', async () => {
		await addRequest({ status: 'rating-exam', reInstructor: 'OT' });
		examBoard('OT');

		await release('1000002');

		expect(await logged()).toMatchObject([
			{
				cid: '1000100',
				event: 'exam.released',
				actor: '1000002',
				detail: { note: `S-GC, card TRK-1. Reason: ${REASON}` }
			}
		]);
	});

	it('logs the admin as actor when an admin releases another’s claim', async () => {
		await addRequest({ status: 'rating-exam', reInstructor: 'OT' });
		examBoard('OT');

		await release('3000009', REASON, ['training:admin']);

		expect(await logged()).toMatchObject([{ event: 'exam.released', actor: '3000009' }]);
	});

	it('logs nothing for a release that is refused', async () => {
		await addRequest({ status: 'rating-exam', reInstructor: 'OT' });
		examBoard('OT');

		expect(await release('1000003')).toMatchObject({ status: 403 });
		expect(await release('1000002', '')).toMatchObject({ status: 400 });
		expect(await logged()).toEqual([]);
	});

	it('messages nobody directly: the student isn’t told', async () => {
		await addRequest({ status: 'rating-exam', reInstructor: 'OT' });
		examBoard('OT');
		const larry = fakeLarry();
		const event = post('1000002', { id: 'req-1', reason: REASON });
		const withLarry = { ...event, platform: { env: { ...TEST_ENV, LARRY: larry.binding } } };

		expect(await actions.releaseExam(withLarry as typeof event)).toEqual({
			flowDone: 'Exam released for Jo Rivera.'
		});
		expect(larry.direct).toEqual([]);
	});

	it('lets the examiner the card names by CID release it', async () => {
		await addRequest({ status: 'rating-exam', reInstructor: '1000002' });
		const trk = examBoard('1000002');

		expect(await release('1000002')).toEqual({ flowDone: 'Exam released for Jo Rivera.' });
		expect(trk.writes('TRK-1')).toEqual([{ [RE_INSTRUCTOR_FIELD]: null }]);
	});

	it('lets a training admin who doesn’t teach release another’s claim', async () => {
		await addRequest({ status: 'rating-exam', reInstructor: 'OT' });
		const trk = examBoard('OT');

		expect(await release('3000009', REASON, ['training:admin'])).toEqual({
			flowDone: 'Exam released for Jo Rivera.'
		});
		expect(trk.writes('TRK-1')).toEqual([{ [RE_INSTRUCTOR_FIELD]: null }]);
		expect(trk.comments()).toEqual([NOTE('Sam Teacher')]);
	});

	it('refuses another evaluator, saying whose claim it is', async () => {
		await addRequest({ status: 'rating-exam', reInstructor: 'OT' });
		const trk = examBoard('OT');

		expect(await release('1000003')).toMatchObject({
			status: 403,
			data: { flowError: 'This exam is claimed by OT, not you.' }
		});
		expect(trk.calls).toEqual([]);
	});

	it('refuses the examiner our row names once the card names someone else, and reads it back', async () => {
		await addRequest({ status: 'rating-exam', reInstructor: 'OT' });
		const trk = examBoard('XX');

		expect(await release('1000002')).toMatchObject({
			status: 403,
			data: { flowError: 'This exam is claimed by XX, not you.' }
		});
		expect(trk.writes()).toEqual([]);
		expect(trk.comments()).toEqual([]);
		expect(await row()).toMatchObject({ reInstructor: 'XX' });
	});

	it('refuses a card that names nobody, and reads it back', async () => {
		await addRequest({ status: 'rating-exam', reInstructor: 'OT' });
		const trk = examBoard(null);

		expect(await release('1000002')).toMatchObject({
			status: 409,
			data: { flowError: 'This exam has no examiner to release.' }
		});
		expect(trk.writes()).toEqual([]);
		expect(trk.comments()).toEqual([]);
		expect(await row()).toMatchObject({ reInstructor: null });
	});

	it('refuses an exam our row says nobody holds, before asking Jira', async () => {
		await addRequest({ status: 'rating-exam' });
		const trk = examBoard(null);

		expect(await release('3000009', REASON, ['training:admin'])).toMatchObject({
			status: 409,
			data: { flowError: 'This exam has no examiner to release.' }
		});
		expect(trk.calls).toEqual([]);
	});

	it('refuses a request no longer at Rating Exam as the claim does', async () => {
		await addRequest({ status: 'needs-catp', reInstructor: 'OT' });
		const trk = examBoard('OT', 'Needs CATP');

		expect(await release('1000002')).toMatchObject({ status: 403, data: { flowError: NOT_YOURS } });
		expect(await release('3000009', REASON, ['training:admin'])).toMatchObject({
			status: 403,
			data: { flowError: NOT_YOURS }
		});
		expect(trk.calls).toEqual([]);
	});

	it('asks for a reason on the dialog’s field, after whose claim it is', async () => {
		await addRequest({ status: 'rating-exam', reInstructor: 'OT' });
		const trk = examBoard('OT');

		expect(await release('1000002', '   ')).toMatchObject({
			status: 400,
			data: { releaseError: 'Give a reason for releasing this exam.' }
		});
		expect(await release('1000002', 'x'.repeat(501))).toMatchObject({
			status: 400,
			data: { releaseError: 'Keep this under 500 characters.' }
		});
		expect(await release('1000003', '')).toMatchObject({
			status: 403,
			data: { flowError: 'This exam is claimed by OT, not you.' }
		});
		expect(trk.calls).toEqual([]);
	});

	it('refuses someone who neither teaches nor is a training admin', async () => {
		await addRequest({ status: 'rating-exam', reInstructor: 'OT' });
		examBoard('OT');

		await expect(release('3000009', REASON, ['training:students:manage'])).rejects.toMatchObject({
			status: 403
		});
	});

	it('says so when Jira won’t take it, as the claim does', async () => {
		await addRequest({ status: 'rating-exam', reInstructor: 'OT' });
		const trk = examBoard('OT');
		trk.fail((call) => call.method === 'PUT', 400);

		expect(await release('1000002')).toMatchObject({
			status: 502,
			data: {
				flowError:
					'Jira would not accept that for TRK-1, so nothing has changed. A training admin can see why on the card.'
			}
		});
		expect(trk.comments()).toEqual([]);
	});
});

describe('/teach, the claim and the result by the 40% rule', () => {
	const KEYED = { ...TEST_ENV, VATUSA_API_KEY: 'made-up-key' } as unknown as Partial<Env>;
	const OVER = "You gave 60% of their training, so you can't examine.";

	/** A POST to `action` by `cid`, with VATUSA's key set. */
	const run = (action: 'claimExam' | 'completeExam' | 'failExam', cid: string) => {
		const event = post(cid, { id: 'req-1' });
		return actions[action]({ ...event, platform: { env: KEYED } } as typeof event);
	};

	/** The student's VATUSA records: OT gave 3 hours on GND, ST (their teacher) 2. */
	function lessons() {
		return fakeVatusaRecords({
			'1000100': [
				{ id: 81_001, instructor_id: 1000002, position: 'XXX_GND', duration: '03:00:00' },
				{ id: 81_002, instructor_id: 1000001, position: 'XXX_GND', duration: '02:00:00' }
			]
		});
	}

	/** TRK at Rating Exam with `fields`, beside `vatusa`. */
	function board(vatusa: ReturnType<typeof fakeVatusaRecords>, fields = {}) {
		const trk = fakeBoard(
			{ 'TRK-1': { status: 'Rating Exam', fields } },
			{
				options: { [RE_INSTRUCTOR_FIELD]: ['OT', 'ST'] },
				transitions: [
					{ id: '2', name: 'To Audit', to: { id: '2', name: 'Audit' } },
					{ id: '3', name: 'To Needs CATP', to: { id: '3', name: 'Needs CATP' } }
				]
			}
		);
		vi.stubGlobal('fetch', identityBeside(routeFetch(trk, vatusa), { users }).fetch);
		return trk;
	}

	beforeEach(async () => {
		await db.insert(teacherQualificationsTable).values([
			{ id: 'q-ot', cid: '1000002', code: 'S-GC', level: 'evaluator', basis: 'manual' },
			{ id: 'q-st', cid: '1000001', code: 'S-GC', level: 'evaluator', basis: 'manual' }
		]);
	});

	it('refuses a claim by an evaluator who gave more than 40%, saying their share', async () => {
		await addRequest({ status: 'rating-exam' });
		const trk = board(lessons());

		expect(await run('claimExam', '1000002')).toMatchObject({
			status: 403,
			data: { flowError: OVER }
		});
		expect(trk.calls).toEqual([]);
	});

	it('lets an allowed evaluator who gave more than 40% claim it, and then record the result', async () => {
		const allowed = [{ cid: '1000002', by: '3000001', at: 1_760_000_000_000 }];
		await addRequest({ status: 'rating-exam', allowedExaminers: allowed });
		const trk = board(lessons());

		expect(await run('claimExam', '1000002')).toEqual({ flowDone: 'Exam claimed for Jo Rivera.' });
		expect(trk.writes('TRK-1')[0]).toEqual({ [RE_INSTRUCTOR_FIELD]: { id: '100' } });

		await db
			.update(enrollmentsTable)
			.set({ reInstructor: 'OT' })
			.where(eq(enrollmentsTable.id, 'req-1'));
		expect(await run('completeExam', '1000002')).toHaveProperty('flowDone');
		expect(trk.moves()).toHaveLength(1);
	});

	it('lets the assigned teacher who gave 40% claim it', async () => {
		await addRequest({ status: 'rating-exam' });
		const trk = board(lessons());

		expect(await run('claimExam', '1000001')).toEqual({ flowDone: 'Exam claimed for Jo Rivera.' });
		expect(trk.writes('TRK-1')[0]).toEqual({ [RE_INSTRUCTOR_FIELD]: { id: '101' } });
	});

	it.each(['completeExam', 'failExam'] as const)(
		'%s: refuses the examiner on the card who gave more than 40%',
		async (action) => {
			await addRequest({ status: 'rating-exam', reInstructor: 'OT' });
			const trk = board(lessons());

			expect(await run(action, '1000002')).toMatchObject({
				status: 403,
				data: { flowError: OVER }
			});
			expect(trk.calls).toEqual([]);
		}
	);

	it.each(['completeExam', 'failExam'] as const)(
		'%s: lets the assigned teacher on the card who gave 40% record it',
		async (action) => {
			await addRequest({ status: 'rating-exam', reInstructor: 'ST' });
			const trk = board(lessons());

			expect(await run(action, '1000001')).toHaveProperty('flowDone');
			expect(trk.moves()).toHaveLength(1);
		}
	);

	it('uses the saved shares while VATUSA is down', async () => {
		await addRequest({ status: 'rating-exam' });
		const vatusa = lessons();
		vatusa.answer('list', 'down');
		const trk = board(vatusa);
		await saveShares(
			db,
			{ id: 'req-1' },
			{
				known: true,
				totalSeconds: 100,
				byTeacher: new Map([
					['1000002', 60],
					['1000001', 40]
				])
			},
			new Date('2026-11-20T12:00:00Z')
		);

		expect(await run('claimExam', '1000002')).toMatchObject({
			status: 403,
			data: { flowError: OVER }
		});
		expect(trk.calls).toEqual([]);
	});

	it('can’t tell while VATUSA is down with nothing saved: everyone but the assigned teacher', async () => {
		await addRequest({ status: 'rating-exam' });
		const vatusa = lessons();
		vatusa.answer('list', 500);
		board(vatusa);

		expect(await run('claimExam', '1000001')).toMatchObject({
			status: 403,
			data: { flowError: NOT_YOURS }
		});
		expect(await run('claimExam', '1000002')).toEqual({ flowDone: 'Exam claimed for Jo Rivera.' });
	});

	it('doesn’t ask VATUSA for Custom Training: only the assigned teacher may not', async () => {
		await addRequest({ status: 'rating-exam', course: 'CUSTOM' });
		const vatusa = lessons();
		board(vatusa);

		expect(await run('claimExam', '1000001')).toMatchObject({
			status: 403,
			data: { flowError: NOT_YOURS }
		});
		expect(await run('claimExam', '1000002')).toEqual({ flowDone: 'Exam claimed for Jo Rivera.' });
		expect(vatusa.calls).toEqual([]);
	});
});

describe('/teach, a pair two active teachers hold, the request holding the newer one’s CID', () => {
	const OLDER = '1000001';
	const NEWER = '1000003';
	const REFUSED = { status: 403, data: { flowError: NOT_YOURS } };

	// 1000003 joined later and was put on the card as ST; 1000001 holds ST too,
	// and keeps the pair as the older of the two.
	beforeEach(async () => {
		await db
			.insert(teachersTable)
			.values({ cid: NEWER, roles: ['MTR'], joinedAt: new Date('2030-01-01T00:00:00Z') });
		users[NEWER] = usersWithInitials({ [NEWER]: 'ST' })[NEWER];
		await qualify([OLDER, NEWER]);
	});

	/** TRK at Rating Exam, its RE Instructor reading ST unless told. */
	function examBoard(value = 'ST') {
		const trk = fakeBoard(
			{ 'TRK-1': { status: 'Rating Exam', fields: { [RE_INSTRUCTOR_FIELD]: { value } } } },
			{
				options: { [RE_INSTRUCTOR_FIELD]: ['OT', 'ST'] },
				transitions: [
					{ id: '2', name: 'To Audit', to: { id: '2', name: 'Audit' } },
					{ id: '3', name: 'To Needs CATP', to: { id: '3', name: 'Needs CATP' } }
				]
			}
		);
		vi.stubGlobal('fetch', identityBeside(routeFetch(trk), { users }).fetch);
		return trk;
	}

	const claimed = () =>
		addRequest({
			status: 'rating-exam',
			teacher: 'OT',
			reInstructor: 'ST',
			reInstructorCid: NEWER
		});

	it('completeTraining: refuses the older teacher, and lets the held one through', async () => {
		await addRequest({ teacherCid: NEWER });
		const trk = fakeTrk();

		expect(await actions.completeTraining(post(OLDER, { id: 'req-1' }))).toMatchObject(REFUSED);
		expect(trk.calls).toEqual([]);

		expect(await actions.completeTraining(post(NEWER, { id: 'req-1' }))).toEqual({
			flowDone: 'Training marked complete for Jo Rivera.'
		});
		expect(trk.moves()).toHaveLength(1);
	});

	it.each(['completeExam', 'failExam'] as const)(
		'%s: refuses the older teacher, and lets the claimant through',
		async (action) => {
			await claimed();
			const trk = examBoard();

			expect(await actions[action](post(OLDER, { id: 'req-1' }))).toMatchObject(REFUSED);
			expect(trk.calls).toEqual([]);

			expect(await actions[action](post(NEWER, { id: 'req-1' }))).toHaveProperty('flowDone');
			expect(trk.moves()).toHaveLength(1);
		}
	);

	it('releaseExam: refuses the older teacher, and lets the claimant through', async () => {
		await claimed();
		const trk = examBoard();
		const release = (cid: string) =>
			actions.releaseExam(post(cid, { id: 'req-1', reason: 'Made-up reason: away.' }));

		expect(await release(OLDER)).toMatchObject({
			status: 403,
			data: { flowError: 'This exam is claimed by ST, not you.' }
		});
		expect(trk.calls).toEqual([]);

		expect(await release(NEWER)).toEqual({ flowDone: 'Exam released for Jo Rivera.' });
		expect(trk.writes('TRK-1')).toEqual([{ [RE_INSTRUCTOR_FIELD]: null }]);
	});

	it('releaseExam: judges a card that names another value now by that value alone', async () => {
		await claimed();
		// Changed on the board since our row was read.
		const trk = examBoard('OT');

		const result = await actions.releaseExam(
			post(NEWER, { id: 'req-1', reason: 'Made-up reason: away.' })
		);
		expect(result).toMatchObject({
			status: 403,
			data: { flowError: 'This exam is claimed by OT, not you.' }
		});
		expect(trk.writes()).toEqual([]);
	});

	it('goes by initials where the request holds no CID: the older teacher’s, as before', async () => {
		await addRequest({ status: 'rating-exam', teacher: 'OT', reInstructor: 'ST' });
		const trk = examBoard();

		expect(await actions.completeExam(post(NEWER, { id: 'req-1' }))).toMatchObject(REFUSED);
		expect(trk.calls).toEqual([]);
		expect(await actions.completeExam(post(OLDER, { id: 'req-1' }))).toHaveProperty('flowDone');
	});
});

describe('/teach, the result needs the evaluator level', () => {
	const allowed = [{ cid: '1000002', by: '3000001', at: 1_760_000_000_000 }];
	const claimed = (overrides: Partial<InsertEnrollment> = {}) =>
		addRequest({
			status: 'rating-exam',
			reInstructor: 'OT',
			reInstructorCid: '1000002',
			...overrides
		});

	it.each(['completeExam', 'failExam'] as const)(
		'%s: refuses the examiner on the card who no longer evaluates the course, as a claim is refused',
		async (action) => {
			// Lowered to Teacher since they claimed it; then with no qualification at all.
			await qualify(['1000002'], 'teacher');
			await claimed();
			const trk = fakeTrk('Rating Exam');

			expect(await actions[action](post('1000002', { id: 'req-1' }))).toMatchObject({
				status: 403,
				data: { flowError: NOT_YOURS }
			});
			await db.delete(teacherQualificationsTable);
			expect(await actions[action](post('1000002', { id: 'req-1' }))).toMatchObject({
				status: 403,
				data: { flowError: NOT_YOURS }
			});
			expect(trk.calls).toEqual([]);
		}
	);

	it.each(['completeExam', 'failExam'] as const)(
		'%s: lets them record it when a training admin allowed them for this exam',
		async (action) => {
			await qualify(['1000002'], 'teacher');
			await claimed({ allowedExaminers: allowed });
			const trk = fakeTrk('Rating Exam');

			expect(await actions[action](post('1000002', { id: 'req-1' }))).toHaveProperty('flowDone');
			expect(trk.moves()).toHaveLength(1);
		}
	);

	it('does not take an allowance for another teacher', async () => {
		await qualify(['1000002'], 'teacher');
		await claimed({ allowedExaminers: [{ ...allowed[0], cid: '1000001' }] });
		const trk = fakeTrk('Rating Exam');

		expect(await actions.completeExam(post('1000002', { id: 'req-1' }))).toMatchObject({
			status: 403,
			data: { flowError: NOT_YOURS }
		});
		expect(trk.calls).toEqual([]);
	});
});
