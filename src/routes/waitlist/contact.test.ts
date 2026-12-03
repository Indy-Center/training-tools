import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database } from '$lib/server/db';
import { testDb } from '$lib/server/test-db';
import { IDENTITY_ENV, identityBeside, testSession } from '$lib/testing/identity';
import { enrollmentsTable, type InsertEnrollment } from '$lib/db/schema/enrollments';
import { rosterMembersTable } from '$lib/db/schema/roster';
import type { VatusaRosterMember } from '$lib/types/vatusa';
import { load } from './+page.server';

/**
 * The sheet's Contact column: a way to reach each student, only by the means
 * they asked for. An email address for email; for Discord, the Discord user id
 * VATUSA has linked to them, for a link to their profile.
 */

let db: Database;

beforeEach(() => {
	db = testDb();
	vi.spyOn(console, 'error').mockImplementation(() => {});
	vi.stubGlobal('fetch', identityBeside(() => new Response(null, { status: 500 })).fetch);
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

async function addStudent(
	cid: string,
	member: { email?: string | null; discordId?: unknown },
	request: Partial<InsertEnrollment>
) {
	await db.insert(rosterMembersTable).values({
		cid,
		firstName: 'Jo',
		lastName: `Rivera ${cid}`,
		rating: 3,
		ratingShort: 'S2',
		membership: 'home',
		facility: 'ZID',
		email: member.email ?? null,
		data: { discord_id: member.discordId ?? null } as unknown as VatusaRosterMember
	});
	await db.insert(enrollmentsTable).values({
		id: `r${cid}`,
		cid,
		course: 'S-LC',
		status: 'waitlist',
		submittedName: 'Jo Rivera',
		createdAt: new Date('2026-09-01T00:00:00Z'),
		...request
	});
}

async function contacts() {
	const data = (await load({
		locals: {
			db,
			session: testSession({ cid: '3000001', name: 'Pat Admin' }, ['training:students:manage'])
		},
		platform: { env: IDENTITY_ENV }
	} as unknown as Parameters<typeof load>[0])) as {
		sheet: {
			rows: { cid: string; contactEmail: string | null; contactDiscordId: string | null }[];
		};
	};
	return Object.fromEntries(
		data.sheet.rows.map((row) => [row.cid, [row.contactEmail, row.contactDiscordId]])
	);
}

describe('/waitlist contact', () => {
	it('gives the address to someone who chose email, and the Discord id to someone who chose Discord', async () => {
		await addStudent(
			'1000001',
			{ email: 'jo@example.invalid', discordId: '123456789012345678' },
			{ notificationPreference: 'email' }
		);
		await addStudent(
			'1000002',
			{ email: 'ana@example.invalid', discordId: '223456789012345678' },
			{ notificationPreference: 'discord' }
		);

		expect(await contacts()).toEqual({
			'1000001': ['jo@example.invalid', null],
			'1000002': [null, '223456789012345678']
		});
	});

	it('gives neither when they chose none, or the way they chose is not on record', async () => {
		await addStudent('1000001', { email: 'jo@example.invalid', discordId: '123' }, {});
		await addStudent('1000002', { discordId: null }, { notificationPreference: 'discord' });
		await addStudent('1000003', { email: null }, { notificationPreference: 'email' });

		expect(await contacts()).toEqual({
			'1000001': [null, null],
			'1000002': [null, null],
			'1000003': [null, null]
		});
	});

	it('ignores a Discord id that is not a snowflake, as VATUSA once sent it as a number', async () => {
		await addStudent(
			'1000001',
			{ discordId: 123456789012345680 },
			{ notificationPreference: 'discord' }
		);
		await addStudent('1000002', { discordId: '' }, { notificationPreference: 'discord' });

		expect(await contacts()).toEqual({
			'1000001': [null, null],
			'1000002': [null, null]
		});
	});
});
