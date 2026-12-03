import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import type { Database } from '$lib/server/db';
import { testDb } from '$lib/server/test-db';
import { enrollmentsTable } from '$lib/db/schema/enrollments';
import { rosterMembersTable } from '$lib/db/schema/roster';
import { fakeLarry } from '$lib/testing/larry';
import { rosterMember } from '$lib/testing/seed';
import { enrol } from './enrol';

/**
 * The one way a request is filed, for `/`'s own action and `/waitlist/enroll`'s:
 * on the in-memory D1, with larry faked at its binding. Jira is left
 * unconfigured, so the card is filed later. Every person is made up.
 */

let db: Database;
let larry: ReturnType<typeof fakeLarry>;
let pending: Promise<unknown>[];
let platform: App.Platform;

beforeEach(async () => {
	db = testDb();
	vi.spyOn(console, 'error').mockImplementation(() => {});
	vi.spyOn(console, 'warn').mockImplementation(() => {});
	larry = fakeLarry();
	pending = [];
	platform = {
		env: { LARRY: larry.binding },
		ctx: { waitUntil: (p: Promise<unknown>) => pending.push(p) }
	} as unknown as App.Platform;
	await db.insert(rosterMembersTable).values(rosterMember({ cid: '1000200' }));
});

afterEach(() => vi.restoreAllMocks());

const own = {
	cid: '1000200',
	course: 'S-GC',
	submittedName: 'Jo Rivera',
	submittedRating: 'S1',
	availability: 'Evenings',
	notificationPreference: 'discord',
	agreedAt: new Date('2026-12-01T00:00:00Z'),
	agreedTermsVersion: 'v-test'
} as const;

const byStaff = {
	cid: '1000200',
	course: 'S-GC',
	submittedName: 'Jo Rivera',
	submittedRating: 'S1',
	availability: null,
	notificationPreference: 'discord',
	enrolledBy: 'Pat Admin'
} as const;

const settle = () => Promise.all(pending);

describe('enrol', () => {
	it("files a student's own request with the terms they agreed to", async () => {
		const result = await enrol(db, platform, own);
		await settle();
		expect(result.ok).toBe(true);
		const [row] = await db.select().from(enrollmentsTable);
		expect(row).toMatchObject({
			cid: '1000200',
			course: 'S-GC',
			status: 'waitlist',
			availability: 'Evenings',
			agreedTermsVersion: 'v-test',
			enrolledBy: null
		});
		expect(row.agreedAt).toBeInstanceOf(Date);
	});

	it('tells the training admins, and not the student who did it themselves', async () => {
		await enrol(db, platform, own);
		await settle();
		expect(larry.channel).toHaveLength(1);
		expect(larry.channel[0]).toMatchObject({ channel: expect.any(String) });
		expect(larry.direct).toHaveLength(0);
	});

	it("files staff's with no terms, no availability, and who enrolled them", async () => {
		const result = await enrol(db, platform, byStaff);
		await settle();
		expect(result.ok).toBe(true);
		const [row] = await db.select().from(enrollmentsTable);
		expect(row).toMatchObject({
			status: 'waitlist',
			availability: null,
			agreedAt: null,
			agreedTermsVersion: null,
			enrolledBy: 'Pat Admin'
		});
	});

	it('messages the student when staff enrol them and they chose Discord', async () => {
		await enrol(db, platform, byStaff);
		await settle();
		expect(larry.channel).toHaveLength(1);
		expect(larry.direct).toHaveLength(1);
		expect(JSON.stringify(larry.direct[0])).toContain('Pat Admin');
		expect(larry.direct[0]).toMatchObject({ cid: '1000200' });
	});

	it('messages no one when they chose email', async () => {
		await enrol(db, platform, { ...byStaff, notificationPreference: 'email' });
		await settle();
		expect(larry.direct).toHaveLength(0);
	});

	it('saves the request and files it later when Jira is not reachable', async () => {
		const result = await enrol(db, platform, byStaff);
		expect(result.ok && result.filed).toBe(false);
		const [row] = await db.select().from(enrollmentsTable);
		expect(row.jiraIssueKey).toBeNull();
		expect(row.jiraSyncError).toMatch(/not configured/);
	});

	it('refuses a student with an open request, and files nothing', async () => {
		await enrol(db, platform, byStaff);
		const again = await enrol(db, platform, { ...byStaff, course: 'A-GC' });
		expect(again).toMatchObject({ ok: false, open: { course: 'S-GC' } });
		expect(await db.select().from(enrollmentsTable)).toHaveLength(1);
	});

	it('counts a paused request as open', async () => {
		await enrol(db, platform, byStaff);
		await db
			.update(enrollmentsTable)
			.set({
				rosterRemovedAt: new Date(Date.now() - 1000),
				restoreBy: new Date(Date.now() + 86_400_000)
			})
			.where(eq(enrollmentsTable.cid, '1000200'));
		expect(await enrol(db, platform, { ...byStaff, course: 'A-GC' })).toMatchObject({ ok: false });
	});

	it('does not count a request at Audit', async () => {
		await enrol(db, platform, byStaff);
		await db
			.update(enrollmentsTable)
			.set({ status: 'certification-update' })
			.where(eq(enrollmentsTable.cid, '1000200'));
		const result = await enrol(db, platform, { ...byStaff, course: 'A-GC' });
		expect(result.ok).toBe(true);
		expect(await db.select().from(enrollmentsTable)).toHaveLength(2);
	});
});
