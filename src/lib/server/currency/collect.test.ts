import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database } from '$lib/server/db';
import { testDb } from '$lib/server/test-db';
import { atcSessionChecksTable, atcSessionsTable } from '$lib/db/schema/currency';
import { rosterMembersTable } from '$lib/db/schema/roster';
import { routeFetch } from '$lib/testing/fetch';
import { rosterMember } from '$lib/testing/seed';
import { fakeVatsim, type FakeAtcSession } from '$lib/testing/vatsim';
import { collectAtcSessions } from './collect';

const NOW = new Date('2027-01-05T12:00:00Z');

let db: Database;

beforeEach(() => {
	db = testDb();
});

async function roster(...cids: string[]) {
	await db.insert(rosterMembersTable).values(cids.map((cid) => rosterMember({ cid })));
}

function vatsim(sessions: Record<string, FakeAtcSession[]> = {}) {
	const fake = fakeVatsim({ sessions });
	vi.stubGlobal('fetch', routeFetch(fake));
	return fake;
}

const kept = () => db.select().from(atcSessionsTable);
const checked = async () =>
	(await db.select().from(atcSessionChecksTable)).map((check) => check.cid).sort();

describe('collectAtcSessions', () => {
	it('keeps finished sessions since the first reported quarter, whatever the callsign', async () => {
		await roster('1000100');
		vatsim({
			'1000100': [
				{ callsign: 'IND_GND', start: '2027-01-05T10:00:00Z', end: null },
				{ callsign: 'ATL_TWR', start: '2026-12-01T00:00:00Z', end: '2026-12-01T02:00:00Z' },
				{ callsign: 'IND_E_TWR', start: '2026-10-01T00:00:00Z', end: '2026-10-01T01:00:00Z' },
				{ callsign: 'IND_GND', start: '2026-09-29T00:00:00Z', end: '2026-09-29T01:00:00Z' }
			]
		});

		const result = await collectAtcSessions(db, NOW);

		expect(result).toEqual({ due: 1, read: 1, added: 2, failed: 0, rateLimited: false });
		expect((await kept()).map((session) => session.callsign).sort()).toEqual([
			'ATL_TWR',
			'IND_E_TWR'
		]);
		expect(await checked()).toEqual(['1000100']);
	});

	it('reads a few controllers a run, those never read first', async () => {
		const cids = Array.from({ length: 8 }, (_, i) => `100010${i}`);
		await roster(...cids);
		await db
			.insert(atcSessionChecksTable)
			.values({ cid: '1000100', checkedAt: new Date('2027-01-01T00:00:00Z') });
		const fake = vatsim();

		const first = await collectAtcSessions(db, NOW);
		expect(first).toMatchObject({ due: 8, read: 6 });
		expect(fake.calls.map((call) => call.cid)).toEqual(cids.slice(1, 7));

		const second = await collectAtcSessions(db, NOW);
		expect(second).toMatchObject({ due: 2, read: 2 });
		expect(fake.calls.slice(6).map((call) => call.cid)).toEqual(['1000107', '1000100']);
	});

	it('leaves alone a controller read within the day, and one off the roster', async () => {
		await roster('1000100');
		await db
			.insert(rosterMembersTable)
			.values(rosterMember({ cid: '1000101', removedAt: new Date('2026-12-01T00:00:00Z') }));
		await db
			.insert(atcSessionChecksTable)
			.values({ cid: '1000100', checkedAt: new Date('2027-01-05T00:00:00Z') });
		const fake = vatsim();

		expect(await collectAtcSessions(db, NOW)).toMatchObject({ due: 0, read: 0 });
		expect(fake.calls).toEqual([]);
	});

	it('does not keep a session twice', async () => {
		await roster('1000100');
		vatsim({
			'1000100': [
				{ callsign: 'IND_GND', start: '2027-01-04T00:00:00Z', end: '2027-01-04T01:00:00Z' }
			]
		});

		await collectAtcSessions(db, NOW);
		const later = new Date('2027-01-06T12:00:00Z');
		expect(await collectAtcSessions(db, later)).toMatchObject({ read: 1, added: 0 });
		expect(await kept()).toHaveLength(1);
	});

	it('stops asking once VATSIM says it is asked too often', async () => {
		await roster('1000100', '1000101', '1000102');
		const fake = vatsim();
		fake.fail(429, (call) => call.cid === '1000101');

		const result = await collectAtcSessions(db, NOW);

		expect(result).toMatchObject({ read: 1, failed: 0, rateLimited: true });
		expect(fake.calls.map((call) => call.cid)).toEqual(['1000100', '1000101']);
		expect(await checked()).toEqual(['1000100']);
	});

	it('leaves a controller whose read failed first in line, and carries on', async () => {
		await roster('1000100', '1000101');
		const fake = vatsim();
		fake.fail(500, (call) => call.cid === '1000100');

		expect(await collectAtcSessions(db, NOW)).toMatchObject({ read: 1, failed: 1 });
		expect(await checked()).toEqual(['1000101']);
	});
});
