import { beforeEach, describe, expect, it, vi } from 'vitest';
import { eq, isNull } from 'drizzle-orm';
import type { VatusaRosterMember } from '$lib/types/vatusa';
import type { Database } from '$lib/server/db';
import { testDb } from '$lib/server/test-db';
import { rosterMembersTable } from '$lib/db/schema/roster';
import { activityLogTable } from '$lib/db/schema/activity-log';
import { fetchRoster } from '$lib/server/vatusa';
import { syncStateTable } from '$lib/db/schema/sync-state';
import { actingAs } from '$lib/server/activity';
import { fakeLarry } from '$lib/testing/larry';
import {
	expectRosterDepartures,
	parseFacilityJoin,
	readRosterHold,
	RosterHoldError,
	syncRoster,
	toRosterRow,
	writeRosterRelease
} from './sync';

vi.mock('$lib/server/vatusa', () => ({ fetchRoster: vi.fn() }));

const NOW = new Date('2026-09-20T12:00:00Z');

function member(overrides: Partial<VatusaRosterMember> = {}): VatusaRosterMember {
	return {
		cid: 1617100,
		fname: 'Jo',
		lname: 'Rivera',
		email: null,
		facility: 'ZID',
		rating: 2,
		rating_short: 'S1',
		membership: 'home',
		created_at: '2025-01-01',
		updated_at: '2026-09-01',
		facility_join: '2025-02-01',
		lastactivity: '2026-09-19',
		flag_homecontroller: true,
		flag_needbasic: false,
		flag_xferOverride: false,
		flag_nameprivacy: false,
		discord_id: '123456789',
		last_promotion: null,
		last_competency_date: null,
		promotion_eligible: false,
		transfer_eligible: null,
		isMentor: false,
		isSupIns: false,
		roles: [],
		...overrides
	} as VatusaRosterMember;
}

let db: Database;

/** VATUSA's next answer: these members, a bare CID standing for `member({ cid })`. */
function vatusaAnswers(list: (number | VatusaRosterMember)[]) {
	vi.mocked(fetchRoster).mockResolvedValueOnce(
		list.map((entry) => (typeof entry === 'number' ? member({ cid: entry }) : entry))
	);
}

/** The CIDs on the mirror and not removed, in order. */
async function active(): Promise<number[]> {
	const rows = await db
		.select({ cid: rosterMembersTable.cid })
		.from(rosterMembersTable)
		.where(isNull(rosterMembersTable.removedAt));
	return rows.map((row) => Number(row.cid)).sort((a, b) => a - b);
}

describe('toRosterRow', () => {
	it('maps a home controller', () => {
		const row = toRosterRow(member(), NOW);
		expect(row.cid).toBe('1617100');
		expect(row.membership).toBe('home');
		expect(row.ratingShort).toBe('S1');
		expect(row.isHomeController).toBe(true);
		expect(row.removedAt).toBeNull();
	});

	// CIDs arrive as numbers from VATUSA but are text keys here, and identity
	// hands us `user.cid` as a string. A mismatch would silently make every
	// controller look unrostered.
	it('stores the CID as a string', () => {
		expect(typeof toRosterRow(member(), NOW).cid).toBe('string');
	});

	it('maps a visiting controller', () => {
		const row = toRosterRow(member({ membership: 'visit', flag_homecontroller: false }), NOW);
		expect(row.membership).toBe('visit');
		expect(row.isHomeController).toBe(false);
	});

	it('treats an unexpected membership value as visiting', () => {
		expect(toRosterRow(member({ membership: 'something-new' }), NOW).membership).toBe('visit');
	});

	// The email column is filled from identity at sign-in. If the sync row ever
	// carried one, the upsert would start overwriting it with VATUSA's null.
	it('never sets an email, so the sync cannot clobber the one from identity', () => {
		const row = toRosterRow(member({ email: 'someone@example.com' }), NOW);
		expect(row).not.toHaveProperty('email');
	});

	it('always clears removedAt, which is what restores a returning member', () => {
		expect(toRosterRow(member(), NOW).removedAt).toBeNull();
	});

	it('keeps the raw payload for fields we have not modelled', () => {
		const row = toRosterRow(member({ isMentor: true }), NOW);
		expect(row.data.isMentor).toBe(true);
	});

	it('survives missing optional strings', () => {
		const row = toRosterRow(
			member({ facility_join: undefined, lastactivity: undefined }) as VatusaRosterMember,
			NOW
		);
		expect(row.facilityJoinedAt).toBeNull();
		expect(row.lastActivityAt).toBeNull();
	});
});

describe('parseFacilityJoin', () => {
	it("reads VATUSA's timestamp", () => {
		expect(parseFacilityJoin('2025-02-01T10:00:00+00:00')?.toISOString()).toBe(
			'2025-02-01T10:00:00.000Z'
		);
	});

	it('returns null for missing or unparseable values, so the sync time is used', () => {
		expect(parseFacilityJoin(null)).toBeNull();
		expect(parseFacilityJoin('')).toBeNull();
		expect(parseFacilityJoin('not a date')).toBeNull();
	});
});

describe('syncRoster — removals', () => {
	const HOUR = 60 * 60 * 1000;
	const START = new Date('2026-10-26T03:30:00Z');
	const at = (hours: number) => new Date(START.getTime() + hours * HOUR);

	/** CIDs 1000001…, as VATUSA members. */
	const cids = (from: number, to: number) =>
		Array.from({ length: to - from + 1 }, (_, i) => 1000000 + from + i);

	async function events(event: string): Promise<number[]> {
		const rows = await db.select().from(activityLogTable);
		return rows
			.filter((row) => row.event === event)
			.map((row) => Number(row.cid))
			.sort((a, b) => a - b);
	}

	// 160 members: the limit is 8, since 5% of 160 is larger than 5.
	beforeEach(async () => {
		vi.mocked(fetchRoster).mockReset();
		db = testDb();
		vatusaAnswers(cids(1, 160));
		await syncRoster(db, at(-1));
	});

	it('removes leavers as normal when there are no more than the limit', async () => {
		vatusaAnswers(cids(1, 152));
		const result = await syncRoster(db, at(0));
		expect(result.removed).toBe(8);
		expect(await active()).toEqual(cids(1, 152));
		expect(await events('roster.left')).toEqual(cids(153, 160));
	});

	it('logs a removal under nobody for the cron, and under the admin who let a held one apply', async () => {
		const actors = async () => [
			...new Set(
				(await db.select().from(activityLogTable))
					.filter((row) => row.event === 'roster.left')
					.map((row) => row.actor)
			)
		];

		vatusaAnswers(cids(1, 158));
		await syncRoster(db, at(0));
		expect(await actors()).toEqual([null]);

		vatusaAnswers(cids(1, 140));
		await expect(syncRoster(db, at(1))).rejects.toThrow();
		await writeRosterRelease(
			db,
			cids(141, 158).map((cid) => String(cid))
		);
		actingAs(db, '9990001');
		vatusaAnswers(cids(1, 140));
		await syncRoster(db, at(2));
		expect(await actors()).toEqual([null, '9990001']);
	});

	it('removes nobody over the limit, but still adds those present, and throws', async () => {
		const arrival = 1009999;
		vatusaAnswers([...cids(1, 151), arrival]);
		await expect(syncRoster(db, at(0))).rejects.toThrow(
			'VATUSA roster would remove 9 of 160 members (limit 8); keeping the mirror. ' +
				'Applies to whoever is still missing at 2026-10-27 03:30 UTC.'
		);
		expect(await active()).toEqual([...cids(1, 160), arrival]);
		expect(await events('roster.left')).toEqual([]);
		expect(await events('roster.joined')).toContain(arrival);
	});

	it('still holds at 23h59, keeping the time the hold started', async () => {
		vatusaAnswers(cids(1, 150));
		await expect(syncRoster(db, at(0))).rejects.toThrow();
		vatusaAnswers(cids(1, 150));
		await expect(syncRoster(db, at(23 + 59 / 60))).rejects.toThrow(
			'VATUSA roster would remove 10 of 160 members (limit 8); keeping the mirror. ' +
				'Applies to whoever is still missing at 2026-10-27 03:30 UTC.'
		);
		expect(await active()).toEqual(cids(1, 160));
	});

	it('removes everyone still missing once 24 hours have passed, and clears the hold', async () => {
		vatusaAnswers(cids(1, 150));
		await expect(syncRoster(db, at(0))).rejects.toThrow();
		vatusaAnswers(cids(1, 150));
		const result = await syncRoster(db, at(24));
		expect(result.removed).toBe(10);
		expect(await active()).toEqual(cids(1, 150));
		expect(await events('roster.left')).toEqual(cids(151, 160));

		// Cleared: the next large drop starts a hold of its own.
		vatusaAnswers(cids(1, 140));
		await expect(syncRoster(db, at(25))).rejects.toThrow('missing at 2026-10-28 04:30 UTC');
	});

	it('lets returners leave the hold and the newly missing join it', async () => {
		vatusaAnswers(cids(1, 150));
		await expect(syncRoster(db, at(0))).rejects.toThrow();

		// 151–155 come back; 141–145 go missing.
		const answer = [...cids(1, 140), ...cids(146, 155)];
		vatusaAnswers(answer);
		await expect(syncRoster(db, at(12))).rejects.toThrow(
			'would remove 10 of 160 members (limit 8); keeping the mirror. ' +
				'Applies to whoever is still missing at 2026-10-27 03:30 UTC.'
		);

		vatusaAnswers(answer);
		await syncRoster(db, at(24));
		expect(await events('roster.left')).toEqual([...cids(141, 145), ...cids(156, 160)]);
	});

	it('clears a hold that shrinks to the limit, and syncs as normal', async () => {
		vatusaAnswers(cids(1, 150));
		await expect(syncRoster(db, at(0))).rejects.toThrow();

		vatusaAnswers(cids(1, 152));
		const result = await syncRoster(db, at(1));
		expect(result.removed).toBe(8);
		expect(await active()).toEqual(cids(1, 152));

		// Cleared: the next large drop starts a hold of its own.
		vatusaAnswers(cids(1, 140));
		await expect(syncRoster(db, at(2))).rejects.toThrow('missing at 2026-10-27 05:30 UTC');
	});
});

describe('syncRoster — expected departures', () => {
	const HOUR = 60 * 60 * 1000;
	const START = new Date('2026-10-26T03:30:00Z');
	const at = (hours: number) => new Date(START.getTime() + hours * HOUR);
	const cids = (from: number, to: number) =>
		Array.from({ length: to - from + 1 }, (_, i) => 1000000 + from + i);
	const strings = (list: number[]) => list.map(String);
	const expectedKey = async () =>
		(await db.select().from(syncStateTable)).find(
			(row) => row.key === 'roster-expected-departures'
		);

	// 160 members, limit 8.
	beforeEach(async () => {
		vi.mocked(fetchRoster).mockReset();
		db = testDb();
		vatusaAnswers(cids(1, 160));
		await syncRoster(db, at(-1));
	});

	it('removes any number the app removed on VATUSA, with no hold, and forgets them', async () => {
		await expectRosterDepartures(db, strings(cids(133, 160)), at(0));
		vatusaAnswers(cids(1, 132));

		expect(await syncRoster(db, at(1))).toMatchObject({ removed: 28 });
		expect(await active()).toEqual(cids(1, 132));
		expect(await readRosterHold(db)).toBeNull();
		expect(await expectedKey()).toBeUndefined();
	});

	it('counts only the unexpected against the limit', async () => {
		await expectRosterDepartures(db, strings(cids(141, 160)), at(0));

		// 20 expected and 8 more: at the limit, so all 28 go.
		vatusaAnswers(cids(1, 132));
		expect(await syncRoster(db, at(1))).toMatchObject({ removed: 28 });
	});

	it('holds everyone when the unexpected alone are over the limit', async () => {
		await expectRosterDepartures(db, strings(cids(141, 160)), at(0));

		// 20 expected and 9 more.
		vatusaAnswers(cids(1, 131));
		await expect(syncRoster(db, at(1))).rejects.toBeInstanceOf(RosterHoldError);
		expect(await active()).toEqual(cids(1, 160));
		// Still expected, for when the hold lifts.
		expect(JSON.parse((await expectedKey())?.value ?? '{}')).toHaveProperty('1000160');
	});

	it('waits for VATUSA to catch up, then spends the expectation once', async () => {
		await expectRosterDepartures(db, strings(cids(151, 160)), at(0));

		// VATUSA still lists them: nobody is restored or removed.
		vatusaAnswers(cids(1, 160));
		expect(await syncRoster(db, at(1))).toMatchObject({ removed: 0, restored: 0 });
		vatusaAnswers(cids(1, 150));
		expect(await syncRoster(db, at(2))).toMatchObject({ removed: 10 });

		// Back, and gone again a week on with others: no longer expected.
		vatusaAnswers(cids(1, 160));
		await syncRoster(db, at(3));
		vatusaAnswers(cids(1, 150));
		await expect(syncRoster(db, at(24 * 7))).rejects.toBeInstanceOf(RosterHoldError);
	});

	it('lets an expectation lapse after a day', async () => {
		await expectRosterDepartures(db, strings(cids(151, 160)), at(0));

		vatusaAnswers(cids(1, 160));
		await syncRoster(db, at(25));
		expect(await expectedKey()).toBeUndefined();
		vatusaAnswers(cids(1, 150));
		await expect(syncRoster(db, at(26))).rejects.toBeInstanceOf(RosterHoldError);
	});

	it('adds to those already expected, and counts everyone when its record is unreadable', async () => {
		await expectRosterDepartures(db, strings(cids(151, 155)), at(0));
		await expectRosterDepartures(db, strings(cids(156, 160)), at(1));
		await expectRosterDepartures(db, [], at(1));
		expect(Object.keys(JSON.parse((await expectedKey())?.value ?? '{}'))).toHaveLength(10);

		await db
			.update(syncStateTable)
			.set({ value: 'not json' })
			.where(eq(syncStateTable.key, 'roster-expected-departures'));
		vatusaAnswers(cids(1, 150));
		await expect(syncRoster(db, at(2))).rejects.toBeInstanceOf(RosterHoldError);
	});
});

describe('syncRoster — releasing a hold', () => {
	const HOUR = 60 * 60 * 1000;
	const START = new Date('2026-10-26T03:30:00Z');
	const at = (hours: number) => new Date(START.getTime() + hours * HOUR);

	const cids = (from: number, to: number) =>
		Array.from({ length: to - from + 1 }, (_, i) => 1000000 + from + i);
	const strings = (list: number[]) => list.map(String);

	async function keys(): Promise<string[]> {
		const rows = await db.select().from(syncStateTable);
		return rows.map((row) => row.key).sort();
	}

	// 160 members, limit 8; 10 go missing and the hold opens.
	beforeEach(async () => {
		vi.mocked(fetchRoster).mockReset();
		db = testDb();
		vatusaAnswers(cids(1, 160));
		await syncRoster(db, at(-1));
		vatusaAnswers(cids(1, 150));
		await expect(syncRoster(db, at(0))).rejects.toThrow();
	});

	it('reads the hold: when it started, when it applies, and who it holds', async () => {
		expect(await readRosterHold(db)).toEqual({
			startedAt: START,
			appliesAt: at(24),
			cids: strings(cids(151, 160))
		});
	});

	it('reads no hold when there is none', async () => {
		expect(await readRosterHold(testDb())).toBeNull();
	});

	it('applies a release that covers every missing CID, and clears both keys', async () => {
		await writeRosterRelease(db, strings(cids(151, 160)));
		vatusaAnswers(cids(1, 150));
		const result = await syncRoster(db, at(1));
		expect(result.removed).toBe(10);
		expect(await active()).toEqual(cids(1, 150));
		expect(await keys()).toEqual([]);
	});

	it('keeps the hold, drops the release and counts the extra one when someone else is missing', async () => {
		await writeRosterRelease(db, strings(cids(151, 160)));
		vatusaAnswers(cids(1, 149));
		const error = await syncRoster(db, at(1)).catch((e: unknown) => e);
		expect(error).toBeInstanceOf(RosterHoldError);
		expect((error as RosterHoldError).moreMissing).toBe(1);
		expect(await active()).toEqual(cids(1, 160));
		expect(await keys()).toEqual(['roster-removal-hold']);
		expect(await readRosterHold(db)).toMatchObject({ startedAt: START });
	});

	it('ignores a release when no hold is open, and drops it', async () => {
		vatusaAnswers(cids(1, 160));
		await syncRoster(db, at(1));
		expect(await keys()).toEqual([]);

		await writeRosterRelease(db, strings(cids(141, 160)));
		vatusaAnswers(cids(1, 140));
		await expect(syncRoster(db, at(2))).rejects.toBeInstanceOf(RosterHoldError);
		expect(await active()).toEqual(cids(1, 160));
		expect(await keys()).toEqual(['roster-removal-hold']);
	});

	it('still applies an expired hold with no release, as before', async () => {
		vatusaAnswers(cids(1, 150));
		const result = await syncRoster(db, at(24));
		expect(result.removed).toBe(10);
		expect(await keys()).toEqual([]);
	});
});

describe('syncRoster — rosterJoinedAt', () => {
	const DAY = 24 * 60 * 60 * 1000;
	const day = (n: number) => new Date(NOW.getTime() + n * DAY);

	async function rosterJoinedAt(cid: number): Promise<Date | null> {
		const rows = await db.select().from(rosterMembersTable);
		return rows.find((row) => row.cid === String(cid))!.rosterJoinedAt;
	}

	beforeEach(async () => {
		vi.mocked(fetchRoster).mockReset();
		db = testDb();
	});

	it('is not stamped on a first population: nobody there is new to the roster', async () => {
		vatusaAnswers([2000001, 2000002]);
		await syncRoster(db, day(0));
		expect(await rosterJoinedAt(2000001)).toBeNull();
	});

	it('is the run that first found a later arrival, and is kept after it', async () => {
		vatusaAnswers([2000001]);
		await syncRoster(db, day(0));
		vatusaAnswers([2000001, member({ cid: 3000001, membership: 'visit' })]);
		await syncRoster(db, day(1));
		vatusaAnswers([2000001, member({ cid: 3000001, membership: 'visit' })]);
		await syncRoster(db, day(2));
		expect(await rosterJoinedAt(3000001)).toEqual(day(1));
		expect(await rosterJoinedAt(2000001)).toBeNull();
	});

	it('is the run that found them back, for a member who left and returned', async () => {
		vatusaAnswers([2000001, 3000001]);
		await syncRoster(db, day(0));
		vatusaAnswers([2000001]);
		await syncRoster(db, day(1));
		vatusaAnswers([2000001, 3000001]);
		await syncRoster(db, day(5));
		expect(await rosterJoinedAt(3000001)).toEqual(day(5));
	});
});

describe('syncRoster — leftHomeAt', () => {
	const DAY = 24 * 60 * 60 * 1000;
	const day = (n: number) => new Date(NOW.getTime() + n * DAY);
	const FILLER = [2000001, 2000002, 2000003];

	/** VATUSA's next answer: `FILLER`'s members, then these. */
	function vatusaAnswers(list: VatusaRosterMember[]) {
		vi.mocked(fetchRoster).mockResolvedValueOnce([
			...FILLER.map((cid) => member({ cid })),
			...list
		]);
	}

	async function leftHomeAt(cid = 3000001): Promise<Date | null> {
		const rows = await db.select().from(rosterMembersTable);
		return rows.find((row) => row.cid === String(cid))!.leftHomeAt;
	}

	beforeEach(async () => {
		vi.mocked(fetchRoster).mockReset();
		db = testDb();
	});

	it('is stamped when a home member goes absent', async () => {
		vatusaAnswers([member({ cid: 3000001 })]);
		await syncRoster(db, day(0));
		expect(await leftHomeAt()).toBeNull();
		vatusaAnswers([]);
		await syncRoster(db, day(1));
		expect(await leftHomeAt()).toEqual(day(1));
	});

	it('is stamped when a home member becomes a visitor', async () => {
		vatusaAnswers([member({ cid: 3000001 })]);
		await syncRoster(db, day(0));
		vatusaAnswers([member({ cid: 3000001, membership: 'visit' })]);
		await syncRoster(db, day(1));
		expect(await leftHomeAt()).toEqual(day(1));
	});

	it('stays null when a visitor who was never home goes absent', async () => {
		vatusaAnswers([member({ cid: 3000001, membership: 'visit' })]);
		await syncRoster(db, day(0));
		vatusaAnswers([]);
		await syncRoster(db, day(1));
		expect(await leftHomeAt()).toBeNull();
	});

	it('is cleared when the member is back as home', async () => {
		vatusaAnswers([member({ cid: 3000001 })]);
		await syncRoster(db, day(0));
		vatusaAnswers([]);
		await syncRoster(db, day(1));
		vatusaAnswers([member({ cid: 3000001 })]);
		await syncRoster(db, day(2));
		expect(await leftHomeAt()).toBeNull();
	});

	it('keeps the first date while the member stays away', async () => {
		vatusaAnswers([member({ cid: 3000001 })]);
		await syncRoster(db, day(0));
		vatusaAnswers([]);
		await syncRoster(db, day(1));
		vatusaAnswers([]);
		await syncRoster(db, day(2));
		expect(await leftHomeAt()).toEqual(day(1));
	});

	it('keeps the date when the member is back only as a visitor, then vanishes', async () => {
		vatusaAnswers([member({ cid: 3000001 })]);
		await syncRoster(db, day(0));
		vatusaAnswers([member({ cid: 3000001, membership: 'visit' })]);
		await syncRoster(db, day(1));
		vatusaAnswers([member({ cid: 3000001, membership: 'visit' })]);
		await syncRoster(db, day(2));
		expect(await leftHomeAt()).toEqual(day(1));
		vatusaAnswers([]);
		await syncRoster(db, day(3));
		expect(await leftHomeAt()).toEqual(day(1));
	});

	it('is not stamped while the removal is held', async () => {
		const many = Array.from({ length: 20 }, (_, i) => member({ cid: 4000000 + i }));
		vatusaAnswers([member({ cid: 3000001 }), ...many]);
		await syncRoster(db, day(0));
		vi.mocked(fetchRoster).mockResolvedValueOnce([member({ cid: 2000001 })]);
		await expect(syncRoster(db, day(1))).rejects.toThrow();
		expect(await leftHomeAt()).toBeNull();

		vi.mocked(fetchRoster).mockResolvedValueOnce([member({ cid: 2000001 })]);
		await syncRoster(db, day(2));
		expect(await leftHomeAt()).toEqual(day(2));
	});
});

describe('syncRoster — telling larry', () => {
	const DAY = 24 * 60 * 60 * 1000;
	const day = (n: number) => new Date(NOW.getTime() + n * DAY);
	// Made-up CIDs; nothing here is a real controller.
	const ROSTER = [5000001, 5000002, 5000003, 5000004, 5000005, 5000006];

	/** larry and the env holding it; `calls` is the CIDs of every `syncMembers()` call, refused or not. */
	function larryEnv(fail = false) {
		const larry = fakeLarry();
		if (fail) larry.refuse('syncMembers', () => true, 'larry is down');
		return {
			env: { LARRY: larry.binding } as Partial<Env>,
			get calls() {
				return larry.calls
					.filter((call) => call.method === 'syncMembers')
					.map((call) => call.request as number[]);
			}
		};
	}

	beforeEach(async () => {
		vi.mocked(fetchRoster).mockReset();
		db = testDb();
		vatusaAnswers(ROSTER.map((cid) => member({ cid })));
		await syncRoster(db, day(0));
	});

	it('sends exactly the member whose rating changed', async () => {
		const larry = larryEnv();
		vatusaAnswers(
			ROSTER.map((cid) =>
				cid === 5000002 ? member({ cid, rating: 3, rating_short: 'S2' }) : member({ cid })
			)
		);

		await syncRoster(db, day(1), larry.env);

		expect(larry.calls).toEqual([[5000002]]);
	});

	it('sends a member who joined and one who left, and nobody unchanged', async () => {
		const larry = larryEnv();
		vatusaAnswers([...ROSTER.slice(0, 5), 5000007].map((cid) => member({ cid })));

		await syncRoster(db, day(1), larry.env);

		expect(larry.calls.flat().sort()).toEqual([5000006, 5000007]);
	});

	it('sends nothing on a first run into an empty table', async () => {
		const larry = larryEnv();
		const empty = testDb();
		vatusaAnswers(ROSTER.map((cid) => member({ cid })));

		const result = await syncRoster(empty, day(1), larry.env);

		expect(result.added).toBe(ROSTER.length);
		expect(larry.calls).toEqual([]);
	});

	it('does not call larry when nothing changed', async () => {
		const larry = larryEnv();
		vatusaAnswers(ROSTER.map((cid) => member({ cid })));

		await syncRoster(db, day(1), larry.env);

		expect(larry.calls).toEqual([]);
	});

	it('still refreshes the roster when larry throws', async () => {
		const larry = larryEnv(true);
		vatusaAnswers([...ROSTER, 5000007].map((cid) => member({ cid })));

		const result = await syncRoster(db, day(1), larry.env);

		expect(larry.calls).toEqual([[5000007]]);
		expect(result.addedCids).toEqual(['5000007']);
		const rows = await db.select({ cid: rosterMembersTable.cid }).from(rosterMembersTable);
		expect(rows.map((row) => row.cid)).toContain('5000007');
	});

	it('still sends an arrival when removals are held, but not the held members', async () => {
		const larry = larryEnv();
		// All six missing is over the limit of five, so the removals wait.
		vatusaAnswers([member({ cid: 5000007 })]);

		await expect(syncRoster(db, day(1), larry.env)).rejects.toThrow(RosterHoldError);

		expect(larry.calls).toEqual([[5000007]]);
	});
});
