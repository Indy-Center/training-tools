import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database } from '$lib/server/db';
import { JIRA_FIELDS } from '$lib/server/jira/fields';
import { testDb } from '$lib/server/test-db';
import { enrollmentsTable, type InsertEnrollment } from '$lib/db/schema/enrollments';
import { teachersTable } from '$lib/db/schema/teachers';
import {
	IDENTITY_ENV,
	identityBeside,
	testSession,
	usersWithInitials,
	type Reply
} from '$lib/testing/identity';
import { describeNamedActions } from '$lib/testing/named-actions';
import { actions } from './+page.server';

describeNamedActions('/teach', actions, [
	'claimExam',
	'completeExam',
	'completeTraining',
	'failExam'
]);

const ENV = {
	JIRA_BASE_URL: 'https://jira.test',
	JIRA_PROJECT_KEY: 'TRK',
	JIRA_USER_EMAIL: 'bot@example.com',
	JIRA_API_TOKEN: 'token',
	...IDENTITY_ENV
} as unknown as Partial<Env>;

let db: Database;

/** Identity's answer for each teacher: their initials, until a test says otherwise. */
let users: Record<string, Reply>;

beforeEach(async () => {
	db = testDb();
	vi.spyOn(console, 'error').mockImplementation(() => {});
	vi.spyOn(console, 'log').mockImplementation(() => {});
	vi.spyOn(console, 'warn').mockImplementation(() => {});
	await db.insert(teachersTable).values([
		{ cid: '1000001', roles: ['INS'] },
		{ cid: '1000002', roles: ['MTR'] }
	]);
	users = usersWithInitials({ '1000001': 'ST', '1000002': 'OT', '1000003': 'XX' });
	// Until `fakeJira()` puts TRK beside it.
	vi.stubGlobal(
		'fetch',
		identityBeside(() => new Response(null, { status: 500 }), { users }).fetch
	);
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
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

/** TRK, as far as these steps touch it: every write is accepted. */
function fakeJira() {
	const calls: { method: string; path: string; body: any }[] = [];
	vi.stubGlobal(
		'fetch',
		identityBeside(
			async (input, request) => {
				const init = request as { method: string; body?: string };
				const path = new URL(String(input)).pathname.replace('/rest/api/3', '');
				calls.push({ method: init.method, path, body: init.body ? JSON.parse(init.body) : null });
				if (path.endsWith('/comment')) return Response.json({}, { status: 201 });
				if (path.endsWith('/transitions') && init.method === 'GET') {
					return Response.json({
						transitions: [
							{ id: '1', name: 'To Rating Exam', to: { id: '1', name: 'Rating Exam' } },
							{ id: '2', name: 'To Audit', to: { id: '2', name: 'Audit' } },
							{ id: '3', name: 'To Needs CATP', to: { id: '3', name: 'Needs CATP' } }
						]
					});
				}
				if (init.method === 'GET') return new Response('not found', { status: 404 });
				return new Response(null, { status: 204 });
			},
			{ users }
		).fetch
	);
	const comments = () =>
		calls
			.filter((call) => call.path.endsWith('/comment'))
			.map((call) => call.body.body.content.map((p: any) => p.content[0].text).join('\n'));
	const moves = () =>
		calls.filter((call) => call.path.endsWith('/transitions') && call.method === 'POST');
	return { calls, comments, moves };
}

describe('/teach ?/failExam keeps Training Completed', () => {
	it('moves to Needs CATP and comments, writing no field to the card', async () => {
		await addRequest({ status: 'rating-exam', reInstructor: 'OT' });
		const jira = fakeJira();

		await actions.failExam(post('1000002', { id: 'req-1' }));

		expect(jira.moves().map((move) => move.body)).toEqual([{ transition: { id: '3' } }]);
		expect(jira.comments()).toHaveLength(1);
		const puts = jira.calls.filter((call) => call.method === 'PUT');
		expect(JSON.stringify(puts)).not.toContain(JIRA_FIELDS.trainingCompleted);
		expect(puts).toEqual([]);
	});
});

/** A POST to `?/completeTraining` by the teacher with this CID. */
function post(cid: string, fields: Record<string, string>) {
	const body = new FormData();
	for (const [name, value] of Object.entries(fields)) body.set(name, value);
	return {
		locals: {
			db,
			session: testSession({ cid, name: 'Sam Teacher' })
		},
		request: new Request('https://training.test/teach?/completeTraining', {
			method: 'POST',
			body
		}),
		platform: { env: ENV }
	} as unknown as Parameters<typeof actions.completeTraining>[0];
}

describe('/teach ?/completeTraining', () => {
	it('lets the teacher on the card end the training, saying no report was filed', async () => {
		await addRequest();
		const jira = fakeJira();

		const result = await actions.completeTraining(post('1000001', { id: 'req-1' }));

		expect(result).toEqual({ flowDone: 'Training marked complete for Jo Rivera.' });
		expect(jira.moves()).toHaveLength(1);
		expect(jira.comments()).toEqual([
			'Training marked complete by Sam Teacher on /teach; no training report filed through the app. (through training.flyindycenter.com)'
		]);
	});

	it("refuses with a 503 while another teacher's initials can't be read, before anything else", async () => {
		await addRequest();
		users['1000002'] = 500;
		const jira = fakeJira();

		const result = await actions.completeTraining(post('1000001', { id: 'req-1' }));

		expect(result).toMatchObject({
			status: 503,
			data: {
				flowError: "Couldn't read initials from Indy Center sign-in. Try again in a few minutes."
			}
		});
		expect(jira.calls).toEqual([]);
		const [row] = await db.select().from(enrollmentsTable);
		expect(row.status).toBe('in-training');
	});

	it('gives the 503 before saying the request is gone', async () => {
		users['1000001'] = 'down';
		fakeJira();

		const result = await actions.completeTraining(post('1000001', { id: 'nothing' }));

		expect(result).toMatchObject({ status: 503 });
	});

	it('takes a card naming a shared pair as the older teacher’s, not the newer one’s', async () => {
		// 1000003 joined later and holds ST too: the pair stays with 1000001.
		await db
			.insert(teachersTable)
			.values({ cid: '1000003', roles: ['MTR'], joinedAt: new Date('2030-01-01T00:00:00Z') });
		users['1000003'] = usersWithInitials({ '1000003': 'ST' })['1000003'];
		await addRequest();
		const jira = fakeJira();

		const newer = await actions.completeTraining(post('1000003', { id: 'req-1' }));
		expect(newer).toMatchObject({ status: 403 });
		expect(jira.calls).toEqual([]);

		const older = await actions.completeTraining(post('1000001', { id: 'req-1' }));
		expect(older).toEqual({ flowDone: 'Training marked complete for Jo Rivera.' });
	});

	it('refuses another teacher, and leaves the card alone', async () => {
		await addRequest();
		const jira = fakeJira();

		const result = await actions.completeTraining(post('1000002', { id: 'req-1' }));

		expect(result).toMatchObject({
			status: 403,
			data: {
				flowError: 'That is not yours to do, or it has already been done. Reload the page.'
			}
		});
		expect(jira.calls).toEqual([]);
	});

	it('refuses a card already at Rating Exam', async () => {
		await addRequest({ status: 'rating-exam' });
		const jira = fakeJira();

		const result = await actions.completeTraining(post('1000001', { id: 'req-1' }));

		expect(result).toMatchObject({
			status: 403,
			data: {
				flowError: 'That is not yours to do, or it has already been done. Reload the page.'
			}
		});
		expect(jira.calls).toEqual([]);
	});

	it('refuses Custom Training sent without a choice', async () => {
		await addRequest({ course: 'CUSTOM' });
		const jira = fakeJira();

		const result = await actions.completeTraining(post('1000001', { id: 'req-1' }));

		expect(result).toMatchObject({
			status: 502,
			data: { flowError: 'Choose whether this training ends in a rating exam.' }
		});
		expect(jira.calls).toEqual([]);
	});

	it('moves Custom Training where the teacher chose', async () => {
		await addRequest({ course: 'CUSTOM' });
		const jira = fakeJira();

		const result = await actions.completeTraining(
			post('1000001', { id: 'req-1', next: 'certification-update' })
		);

		expect(result).toEqual({ flowDone: 'Training marked complete for Jo Rivera.' });
		expect(jira.moves().map((move) => move.body)).toEqual([{ transition: { id: '2' } }]);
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
	});

	it('lets the examiner on the card record it, saying no report was filed', async () => {
		await addRequest({ status: 'rating-exam', reInstructor: 'OT' });
		const jira = fakeJira();

		const result = await run('1000002');

		expect(result).toEqual({ flowDone: done });
		expect(jira.comments()).toEqual([comment]);
		expect(jira.moves().map((move) => move.body)).toEqual([{ transition: { id: moveId } }]);
	});

	it('refuses the teacher on the card, even when put there as examiner', async () => {
		await addRequest({ status: 'rating-exam', reInstructor: 'ST' });
		const jira = fakeJira();

		expect(await run('1000001')).toMatchObject({ status: 403, data: { flowError: NOT_YOURS } });
		expect(jira.calls).toEqual([]);
	});

	it('refuses another evaluator', async () => {
		await addRequest({ status: 'rating-exam', reInstructor: 'OT' });
		const jira = fakeJira();

		expect(await run('1000003')).toMatchObject({ status: 403, data: { flowError: NOT_YOURS } });
		expect(jira.calls).toEqual([]);
	});

	it('refuses a card not at Rating Exam', async () => {
		await addRequest({ status: 'in-training', reInstructor: 'OT' });
		const jira = fakeJira();

		expect(await run('1000002')).toMatchObject({ status: 403, data: { flowError: NOT_YOURS } });
		expect(jira.calls).toEqual([]);
	});
});
