import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database } from '$lib/server/db';
import { testDb } from '$lib/server/test-db';
import { routeFetch } from '$lib/testing/fetch';
import { IDENTITY_ENV, identityBeside, testSession } from '$lib/testing/identity';
import { JIRA_ENV, fakeBoard } from '$lib/testing/jira';
import { fakeLarry } from '$lib/testing/larry';
import { TEACHER, seedStudent } from '$lib/testing/seed';
import { JIRA_FIELDS } from '$lib/server/jira/fields';
import { actions } from './+page.server';

/**
 * Edit availability on `/waitlist` tells the request's teacher of the change,
 * except when the admin saving it is that teacher. Every person is made up.
 */

let db: Database;
let larry: ReturnType<typeof fakeLarry>;
let env: Record<string, unknown>;

beforeEach(async () => {
	vi.spyOn(console, 'info').mockImplementation(() => {});
	vi.spyOn(console, 'error').mockImplementation(() => {});
	vi.spyOn(console, 'warn').mockImplementation(() => {});
	db = testDb();
	const { users } = await seedStudent(db, { request: { availability: 'Weekends' } });
	const trk = fakeBoard({
		'TRK-1': { status: 'In Training', fields: { [JIRA_FIELDS.availability]: 'Weekends' } }
	});
	larry = fakeLarry();
	env = { ...JIRA_ENV, ...IDENTITY_ENV, LARRY: larry.binding };
	vi.stubGlobal('fetch', identityBeside(routeFetch(trk), { users }).fetch);
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

function edit(who: { cid: string; name: string }) {
	const body = new FormData();
	body.set('id', 'req-1');
	body.set('availability', 'Weeknights');
	return actions.editAvailability!({
		locals: { db, session: testSession(who, ['training:students:manage']) },
		platform: { env },
		request: new Request('https://training.test/waitlist?/editAvailability', {
			method: 'POST',
			body
		})
	} as unknown as Parameters<NonNullable<typeof actions.editAvailability>>[0]) as Promise<any>;
}

describe('/waitlist: editAvailability tells the teacher', () => {
	it('messages the teacher when another admin saves', async () => {
		await edit({ cid: '3000001', name: 'Pat Admin' });
		expect(larry.direct).toHaveLength(1);
		expect(larry.direct[0]).toMatchObject({ cid: TEACHER.cid });
	});

	it('tells nobody when the admin saving is the teacher', async () => {
		await edit({ cid: TEACHER.cid, name: 'Sam Teacher' });
		expect(larry.direct).toHaveLength(0);
	});
});
