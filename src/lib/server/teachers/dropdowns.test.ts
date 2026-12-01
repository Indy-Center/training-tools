import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { syncStateTable } from '$lib/db/schema/sync-state';
import { teachersTable } from '$lib/db/schema/teachers';
import type { Database } from '$lib/server/db';
import { RE_INSTRUCTOR_FIELD, TEACHER_FIELD } from '$lib/server/jira/status';
import { testDb } from '$lib/server/test-db';
import { IDENTITY_ENV, identityBeside, usersWithInitials, type Reply } from '$lib/testing/identity';
import { checkTeacherDropdowns } from './dropdowns';
import { InitialsUnavailable } from './initials';

/**
 * The check of TRK's teacher dropdowns, as far as identity goes. In-memory D1;
 * identity and Jira's create metadata faked at `fetch`, larry as a binding.
 * Made-up people.
 */

let db: Database;

beforeEach(async () => {
	db = testDb();
	vi.spyOn(console, 'error').mockImplementation(() => {});
	// Migration 0010 seeds the real teacher roster; start from ours instead.
	await db.delete(teachersTable);
	await db.insert(teachersTable).values([
		{ cid: '2000001', roles: ['MTR'] },
		{ cid: '2000002', roles: ['MTR'] }
	]);
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

/** TRK offering QX and QZ as teachers, and identity answering with `users`. */
function check(users: Record<string, Reply>) {
	vi.stubGlobal(
		'fetch',
		identityBeside(
			async () =>
				Response.json({
					isLast: true,
					fields: [
						{ fieldId: TEACHER_FIELD, allowedValues: [{ value: 'QX' }, { value: 'QZ' }] },
						{ fieldId: RE_INSTRUCTOR_FIELD, allowedValues: [] }
					]
				}),
			{ users }
		).fetch
	);

	const sent: string[] = [];
	const env = {
		JIRA_BASE_URL: 'https://jira.test',
		JIRA_PROJECT_KEY: 'TRK',
		JIRA_USER_EMAIL: 'bot@example.com',
		JIRA_API_TOKEN: 'token',
		...IDENTITY_ENV,
		LARRY: {
			enqueue: async (message: { embeds: { title: string }[] }) => {
				sent.push(message.embeds[0].title);
			}
		}
	} as unknown as Partial<Env>;

	return { sent, result: checkTeacherDropdowns(db, env) };
}

describe('the teacher dropdown check and identity', () => {
	it("compares TRK's options with the teachers' initials from identity", async () => {
		const { sent, result } = check(usersWithInitials({ '2000001': 'QX', '2000002': 'QZ' }));

		expect(await result).toMatchObject({
			teacher: { add: [], remove: [] },
			notified: false
		});
		expect(sent).toEqual([]);
	});

	it.each([
		['is down', 'down'],
		['answers 500', 500]
	] as const)(
		'stops, storing and telling nothing, while identity %s for one teacher',
		async (_, reply) => {
			// Read as having no initials, 2000002 would be wanted by CID and QZ unwanted.
			const { sent, result } = check({
				...usersWithInitials({ '2000001': 'QX' }),
				'2000002': reply
			});

			await expect(result).rejects.toBeInstanceOf(InitialsUnavailable);

			expect(await db.select().from(syncStateTable)).toEqual([]);
			expect(sent).toEqual([]);
		}
	);
});
