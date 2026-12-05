import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database } from '$lib/server/db';
import { testDb } from '$lib/server/test-db';
import { enrollmentsTable } from '$lib/db/schema/enrollments';
import { teachersTable } from '$lib/db/schema/teachers';
import { TEACHER_FIELD } from '$lib/server/jira/status';
import {
	IDENTITY_ENV,
	identityBeside,
	testSession,
	usersWithInitials,
	type Reply
} from '$lib/testing/identity';
import { describeNamedActions } from '$lib/testing/named-actions';
import { actions } from './+page.server';

describeNamedActions('/waitlist', actions, [
	'assignVatusa',
	'completeVatusa',
	'assignTeacher',
	'changeTeacher',
	'changeNextLesson',
	'place',
	'allowExaminer',
	'discardLesson',
	'changeCourse',
	'removeStudent',
	'withdrawStudent',
	'editAvailability',
	'restoreNow',
	'closeForGood',
	'keepInLine',
	'stopKeepingInLine'
]);

/**
 * Remove, with its reason: the field, then the move, then the comment. A
 * reason missing, or one only the roster-removal pass sets, is refused before
 * Jira is asked anything. Against the in-memory D1, with TRK faked.
 */
describe('/waitlist ?/removeStudent', () => {
	const REMOVAL_REASON = 'customfield_10323';
	const env = {
		JIRA_BASE_URL: 'https://jira.test',
		JIRA_PROJECT_KEY: 'TRK',
		JIRA_USER_EMAIL: 'bot@example.com',
		JIRA_API_TOKEN: 'token'
	} as unknown as Env;

	let db: Database;
	let calls: { method: string; path: string; body: any }[];

	beforeEach(async () => {
		db = testDb();
		calls = [];
		vi.spyOn(console, 'log').mockImplementation(() => {});
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		await db.insert(enrollmentsTable).values({
			id: 'req-1',
			cid: '1000001',
			course: 'S-LC',
			status: 'waitlist',
			submittedName: 'Jo Rivera',
			notificationPreference: 'discord',
			createdAt: new Date('2026-09-01T00:00:00Z'),
			jiraIssueKey: 'TRK-9001',
			announcedStatus: 'waitlist'
		});

		let status = 'Waitlist';
		vi.stubGlobal(
			'fetch',
			vi.fn(async (url: string, init: { method: string; body?: string }) => {
				const path = new URL(url).pathname.replace('/rest/api/3', '');
				const body = init.body ? JSON.parse(init.body) : undefined;
				calls.push({ method: init.method, path, body });
				if (path.endsWith('/comment')) return Response.json({}, { status: 201 });
				if (path.endsWith('/transitions') && init.method === 'GET') {
					return Response.json({
						transitions: [{ id: '13', name: 'Remove', to: { id: '6', name: 'Removed' } }]
					});
				}
				if (path.endsWith('/transitions')) {
					status = 'Removed';
					return new Response(null, { status: 204 });
				}
				if (init.method === 'PUT') return new Response(null, { status: 204 });
				return Response.json({
					key: 'TRK-9001',
					fields: { status: { name: status }, updated: '2026-11-08T10:00:00.000Z' }
				});
			})
		);
	});

	afterEach(() => {
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	async function post(fields: Record<string, string>): Promise<any> {
		const body = new FormData();
		for (const [name, value] of Object.entries(fields)) body.set(name, value);
		return actions.removeStudent!({
			locals: {
				db,
				session: testSession({ cid: '3000001', name: 'Pat Admin' }, ['training:students:manage'])
			},
			platform: { env },
			request: new Request('http://localhost/waitlist?/removeStudent', { method: 'POST', body })
		} as unknown as Parameters<NonNullable<typeof actions.removeStudent>>[0]);
	}

	/** The writes, in order: field writes, moves and comments. Reads left out. */
	const writes = () =>
		calls
			.filter((call) => call.method !== 'GET')
			.map((call) =>
				call.path.endsWith('/comment')
					? {
							comment: call.body.body.content.map((p: any) => p.content[0].text).join('\n')
						}
					: call.path.endsWith('/transitions')
						? { move: call.body.transition.id }
						: { fields: call.body.fields }
			);

	it('writes the reason, then moves the card to Removed, then names the reason in a comment', async () => {
		const result = await post({ id: 'req-1', reason: 'no-response' });

		expect(result).toEqual({ sheetDone: 'Jo Rivera removed.' });
		// The read-back's own date write (Removed) follows; the first three are the action's.
		expect(writes().slice(0, 3)).toEqual([
			{ fields: { [REMOVAL_REASON]: { id: '10181' } } },
			{ move: '13' },
			{ comment: 'Removed by Pat Admin: No response. (through training.flyindycenter.com)' }
		]);
	});

	it('refuses a removal with no reason, asking Jira nothing', async () => {
		const result = await post({ id: 'req-1' });

		expect(result.status).toBe(400);
		expect(result.data).toEqual({ sheetError: 'Pick a reason for removing Jo Rivera.' });
		expect(calls).toEqual([]);
	});

	it('refuses Roster removal posted by hand, asking Jira nothing', async () => {
		const result = await post({ id: 'req-1', reason: 'roster-removal' });

		expect(result.status).toBe(400);
		expect(result.data).toEqual({ sheetError: 'Pick a reason for removing Jo Rivera.' });
		expect(calls).toEqual([]);
	});
});

/**
 * Assigning and changing a teacher write the teacher's initials to the card,
 * and those are identity's. Identity and TRK are both faked at `fetch`.
 */
describe('/waitlist ?/assignTeacher and ?/changeTeacher', () => {
	const env = {
		JIRA_BASE_URL: 'https://jira.test',
		JIRA_PROJECT_KEY: 'TRK',
		JIRA_USER_EMAIL: 'bot@example.com',
		JIRA_API_TOKEN: 'token',
		...IDENTITY_ENV
	} as unknown as Env;
	const UNREADABLE = "Couldn't read initials from Indy Center sign-in. Try again in a few minutes.";

	let db: Database;
	let calls: { method: string; path: string; body: any }[];

	beforeEach(async () => {
		db = testDb();
		calls = [];
		vi.spyOn(console, 'log').mockImplementation(() => {});
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		vi.spyOn(console, 'error').mockImplementation(() => {});
		await db.delete(teachersTable);
		await db.insert(teachersTable).values([
			{ cid: '2000001', roles: ['INS'], joinedAt: new Date('2026-01-01T00:00:00Z') },
			{ cid: '2000002', roles: ['INS'], joinedAt: new Date('2026-02-01T00:00:00Z') }
		]);
		await db.insert(enrollmentsTable).values({
			id: 'req-1',
			cid: '1000001',
			// Custom Training: any teacher may take it, and it has no VATUSA course.
			course: 'CUSTOM',
			status: 'waitlist',
			submittedName: 'Jo Rivera',
			notificationPreference: 'discord',
			createdAt: new Date('2026-09-01T00:00:00Z'),
			jiraIssueKey: 'TRK-9001',
			announcedStatus: 'waitlist'
		});
	});

	afterEach(() => {
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	/** TRK's Teacher list offers both pairs and both CIDs; every write is accepted. */
	function fake(users: Record<string, Reply>) {
		vi.stubGlobal(
			'fetch',
			identityBeside(
				async (input, request) => {
					const init = request as { method: string; body?: string };
					const path = new URL(String(input)).pathname.replace('/rest/api/3', '');
					calls.push({
						method: init.method,
						path,
						body: init.body ? JSON.parse(init.body) : undefined
					});
					if (path.endsWith('/editmeta')) {
						return Response.json({
							fields: {
								[TEACHER_FIELD]: {
									allowedValues: [
										{ id: '301', value: 'QX' },
										{ id: '302', value: 'QZ' },
										{ id: '303', value: '2000001' },
										{ id: '304', value: '2000002' }
									]
								}
							}
						});
					}
					if (path.endsWith('/comment')) return Response.json({}, { status: 201 });
					if (path.endsWith('/transitions') && init.method === 'GET') {
						return Response.json({
							transitions: [{ id: '21', name: 'Assign', to: { id: '2', name: 'In Training' } }]
						});
					}
					if (init.method === 'GET') return new Response('not found', { status: 404 });
					return new Response(null, { status: 204 });
				},
				{ users }
			).fetch
		);
	}

	async function post(action: 'assignTeacher' | 'changeTeacher', teacher: string): Promise<any> {
		const body = new FormData();
		body.set('id', 'req-1');
		body.set('teacher', teacher);
		return actions[action]!({
			locals: {
				db,
				session: testSession({ cid: '3000001', name: 'Pat Admin' }, ['training:students:manage'])
			},
			platform: { env },
			request: new Request(`http://localhost/waitlist?/${action}`, { method: 'POST', body })
		} as unknown as Parameters<NonNullable<typeof actions.assignTeacher>>[0]);
	}

	const teacherWrites = () =>
		calls.filter((call) => call.method === 'PUT').map((call) => call.body.fields[TEACHER_FIELD]);

	it("gives the card the teacher's initials as identity has them", async () => {
		fake(usersWithInitials({ '2000001': 'QX', '2000002': 'QZ' }));

		const result = await post('assignTeacher', '2000002');

		expect(result).toEqual({ sheetDone: 'Teacher assigned for Jo Rivera.' });
		expect(teacherWrites()).toEqual([{ id: '302' }]);
	});

	it('gives the card the CID of a teacher identity has no initials for', async () => {
		// 2000002 has never signed in: a 404, which is not a failure.
		fake(usersWithInitials({ '2000001': 'QX' }));

		const result = await post('assignTeacher', '2000002');

		expect(result).toEqual({ sheetDone: 'Teacher assigned for Jo Rivera.' });
		expect(teacherWrites()).toEqual([{ id: '304' }]);
	});

	it('gives the card the CID of the newer holder of a shared pair, never the pair', async () => {
		fake(usersWithInitials({ '2000001': 'QX', '2000002': 'QX' }));

		expect(await post('assignTeacher', '2000002')).toEqual({
			sheetDone: 'Teacher assigned for Jo Rivera.'
		});
		expect(teacherWrites()).toEqual([{ id: '304' }]);
	});

	const held = async () => (await db.select().from(enrollmentsTable))[0].teacherCid;

	it('holds the CID of the teacher it assigns, whatever the card names them by', async () => {
		fake(usersWithInitials({ '2000001': 'QX', '2000002': 'QX' }));

		await post('assignTeacher', '2000002');

		expect(await held()).toBe('2000002');
	});

	it('holds the new teacher’s CID after a change of teacher', async () => {
		fake(usersWithInitials({ '2000001': 'QX', '2000002': 'QZ' }));
		await db
			.update(enrollmentsTable)
			.set({ status: 'in-training', teacher: 'QX', teacherCid: '2000001' });

		expect(await post('changeTeacher', '2000002')).toEqual({
			sheetDone: 'Teacher changed for Jo Rivera.'
		});
		expect(teacherWrites()).toEqual([{ id: '302' }]);
		expect(await held()).toBe('2000002');
	});

	it.each([
		['assignTeacher', null],
		['changeTeacher', '2000001']
	] as const)('%s holds what it held when Jira refuses the teacher', async (action, before) => {
		fake(usersWithInitials({ '2000001': 'QX', '2000002': 'QZ' }));
		const accepted = globalThis.fetch;
		vi.stubGlobal('fetch', async (input: string, init: { method: string }) =>
			init?.method === 'PUT' && String(input).startsWith('https://jira.test')
				? Response.json({ errors: { x: 'no' } }, { status: 400 })
				: accepted(input, init as RequestInit)
		);
		if (action === 'changeTeacher') {
			await db
				.update(enrollmentsTable)
				.set({ status: 'in-training', teacher: 'QX', teacherCid: '2000001' });
		}

		expect((await post(action, '2000002')).status).toBe(502);
		expect(await held()).toBe(before);
	});

	it.each(['assignTeacher', 'changeTeacher'] as const)(
		"%s refuses with a 503 while any teacher's lookup is failing: no Jira call, no write",
		async (action) => {
			// The teacher being assigned is readable; another one is not.
			fake({ ...usersWithInitials({ '2000002': 'QZ' }), '2000001': 500 });
			// Each at a stage it is for: the stage is asked first.
			if (action === 'changeTeacher') {
				await db.update(enrollmentsTable).set({ status: 'in-training', teacher: 'QX' });
			}
			const before = await db.select().from(enrollmentsTable);

			const result = await post(action, '2000002');

			expect(result.status).toBe(503);
			expect(result.data).toEqual({ sheetError: UNREADABLE });
			expect(calls).toEqual([]);
			expect(await db.select().from(enrollmentsTable)).toEqual(before);
		}
	);

	it('refuses the same way when identity cannot be reached at all', async () => {
		fake({ '2000001': 'down', '2000002': 'down' });

		const result = await post('assignTeacher', '2000002');

		expect(result.status).toBe(503);
		expect(result.data).toEqual({ sheetError: UNREADABLE });
		expect(calls).toEqual([]);
	});
});
