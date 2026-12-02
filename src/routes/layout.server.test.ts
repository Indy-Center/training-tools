import { describe, expect, it } from 'vitest';
import { testDb } from '$lib/server/test-db';
import { cookieJar } from '$lib/testing/identity';
import { load } from './+layout.server';

type LoadEvent = Parameters<typeof load>[0];

function visit(cookies: Record<string, string> = {}) {
	return load({
		locals: { db: testDb(), session: null },
		cookies: cookieJar(cookies).cookies
	} as unknown as LoadEvent);
}

describe('the root layout load, on the time zone', () => {
	it('hands on the zone the shared cookie holds', async () => {
		const data = await visit({ 'indy-time-zone': 'America/Chicago' });

		expect(data?.timeZone).toEqual({ kind: 'zone', zone: 'America/Chicago' });
	});

	it('hands on Zulu when the cookie chose it', async () => {
		const data = await visit({ 'indy-time-zone': 'zulu' });

		expect(data?.timeZone).toEqual({ kind: 'zulu' });
	});

	it('hands on none when nothing is saved', async () => {
		const data = await visit();

		expect(data?.timeZone).toBeUndefined();
	});
});
