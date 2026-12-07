import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import type { Database } from '$lib/server/db';
import { testDb } from '$lib/server/test-db';
import { testSession } from '$lib/testing/identity';
import { rosterMember } from '$lib/testing/seed';
import { certificationsTable } from '$lib/db/schema/certifications';
import { enrollmentsTable, type InsertEnrollment } from '$lib/db/schema/enrollments';
import { rosterMembersTable } from '$lib/db/schema/roster';
import { teachersTable } from '$lib/db/schema/teachers';
import { actions, load } from './+page.server';
import { load as tier2Load } from './enroll/tier-2/+page.server';

/**
 * `/` for a student whose request is at Audit (decisions/0050): closed to them,
 * so they see the next course's view, with the course being audited counted
 * as held. The people and requests are made up.
 */

const CID = '1000400';
let db: Database;

beforeEach(async () => {
	db = testDb();
	await db
		.insert(rosterMembersTable)
		.values(rosterMember({ cid: CID, firstName: 'Lee', lastName: 'Sample' }));
	// VATSIM's session history, empty: no consolidation hours to count.
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => Response.json({ items: [], count: 0 }))
	);
});

afterEach(() => {
	vi.unstubAllGlobals();
});

async function holds(...codes: ('S-GC' | 'A-GC' | 'T-RC' | 'T2-CTR')[]) {
	await db.insert(certificationsTable).values(
		codes.map((code, i) => ({
			id: `cert-${code}-${i}`,
			cid: CID,
			code,
			kind: code === 'T2-CTR' ? ('endorsement' as const) : ('certification' as const),
			grantBasis: 'manual' as const
		}))
	);
}

async function requestFor(fields: Partial<InsertEnrollment> & { id: string; course: string }) {
	await db.insert(enrollmentsTable).values({
		cid: CID,
		status: 'certification-update',
		submittedName: 'Lee Sample',
		createdAt: new Date('2026-03-01T12:00:00Z'),
		...fields
	} as InsertEnrollment);
}

const locals = () =>
	({
		db,
		// A Discord account linked in identity, so Discord may be chosen at enrolling.
		session: testSession({ cid: CID, name: 'Lee Sample', division: 'USA', discordId: '4242' })
	}) as App.Locals;

type LoadEvent = Parameters<typeof load>[0];
type Data = Exclude<Awaited<ReturnType<typeof load>>, void>;

const visit = async (url = 'https://training.test/') =>
	(await load({ locals: locals(), url: new URL(url) } as unknown as LoadEvent)) as Data;

function post(action: 'enroll' | 'withdraw', fields: Record<string, string>) {
	const body = new FormData();
	for (const [name, value] of Object.entries(fields)) body.set(name, value);
	return actions[action]({
		locals: locals(),
		request: new Request(`https://training.test/?/${action}`, { method: 'POST', body }),
		platform: undefined
	} as unknown as Parameters<(typeof actions)['enroll']>[0]);
}

const enrollFor = (course: string) =>
	post('enroll', {
		course,
		notificationPreference: 'discord',
		availability: 'Evenings',
		agreed: 'on'
	});

describe('/ for a student at Audit', () => {
	it('shows the next course’s view, consolidating for it, with the course just finished', async () => {
		await holds('S-GC', 'A-GC');
		// Held: the card lacks what the certification needs, so S-LC is not granted yet.
		await requestFor({ id: 'req-audit', course: 'S-LC', certificationHold: 'training-completed' });

		const data = await visit();

		expect(data.flow).toBe('consolidating');
		expect(data.nextCourse).toBe('A-LC');
		expect(data.request).toBeNull();
		expect(data.finished).toBe('S-LC');
	});

	it('offers enrolling in the course after the one held for evidence, showing only what is held', async () => {
		await requestFor({ id: 'req-audit', course: 'S-GC', certificationHold: 'training-completed' });

		const data = await visit();

		expect(data.flow).toBe('enroll');
		expect(data.courseOptions).not.toContain('S-GC');
		expect(data.courseOptions).toContain('S-LC');
		expect(data.enroll?.credentials).toEqual({ certification: null, endorsements: [] });
		expect(data.finished).toBe('S-GC');
	});

	it('shows the certification once it is granted, and the same next course', async () => {
		await holds('S-GC');
		await requestFor({
			id: 'req-audit',
			course: 'S-GC',
			certificationAppliedAt: new Date('2026-03-10T12:00:00Z')
		});

		const data = await visit();

		expect(data.flow).toBe('enroll');
		expect(data.courseOptions).not.toContain('S-GC');
		expect(data.enroll?.credentials.certification).toBe('S-GC');
	});

	it('enrols them in the next course, leaving the audited one at Audit', async () => {
		await requestFor({ id: 'req-audit', course: 'S-GC' });

		await expect(enrollFor('S-LC')).rejects.toMatchObject({ status: 303, location: '/' });

		const rows = await db.query.enrollmentsTable.findMany({
			where: eq(enrollmentsTable.cid, CID)
		});
		expect(rows.map((row) => [row.course, row.status]).sort()).toEqual([
			['S-GC', 'certification-update'],
			['S-LC', 'waitlist']
		]);
	});

	it('refuses enrolling in the course being audited, as one not offered', async () => {
		await requestFor({ id: 'req-audit', course: 'S-GC' });

		expect(await enrollFor('S-GC')).toMatchObject({
			status: 409,
			data: {
				formError:
					'The course you can enroll in has changed. Reload this page to see your next course.'
			}
		});
	});

	it('refuses withdrawing it', async () => {
		await requestFor({ id: 'req-audit', course: 'S-GC' });

		expect(await post('withdraw', { id: 'req-audit' })).toMatchObject({
			status: 409,
			data: { formError: 'Your training is finished, so there is nothing to withdraw.' }
		});
	});

	it('offers Tier 2 when the course at Audit is E-RC', async () => {
		await db
			.update(rosterMembersTable)
			.set({ rating: 5, ratingShort: 'C1' })
			.where(eq(rosterMembersTable.cid, CID));
		await holds('T-RC');
		await requestFor({ id: 'req-audit', course: 'E-RC' });

		expect((await visit()).tier2Due).toBe(true);
		await expect(
			tier2Load({ locals: locals() } as unknown as Parameters<typeof tier2Load>[0])
		).resolves.toMatchObject({ courseUrl: expect.anything() });
	});

	it('opens on /teach for a teacher with nothing left once it is counted', async () => {
		await db.insert(teachersTable).values({ cid: CID, roles: ['MTR'] });
		await holds('T-RC', 'T2-CTR');
		await requestFor({ id: 'req-audit', course: 'E-RC' });

		await expect(visit()).rejects.toMatchObject({ status: 303, location: '/teach' });
		// The header's link back still reaches it.
		expect((await visit('https://training.test/?view=student')).finished).toBe('E-RC');
	});
});

describe('/ for a student at Audit with a newer request', () => {
	beforeEach(async () => {
		await holds('S-GC', 'A-GC');
		await requestFor({ id: 'req-audit', course: 'S-LC' });
		await requestFor({
			id: 'req-next',
			course: 'A-LC',
			status: 'waitlist',
			createdAt: new Date('2026-06-01T12:00:00Z')
		});
	});

	it('shows the newer request, and no congratulations', async () => {
		const data = await visit();

		expect(data.flow).toBe('waitlist');
		expect(data.request?.id).toBe('req-next');
		expect(data.finished).toBeNull();
	});

	it('refuses enrolling again', async () => {
		expect(await enrollFor('A-LC')).toMatchObject({
			status: 409,
			data: { formError: 'You already have an open training request.' }
		});
	});

	it('does not bring back the audited request once the newer is withdrawn', async () => {
		await expect(post('withdraw', { id: 'req-next' })).rejects.toMatchObject({ status: 303 });

		const data = await visit();

		expect(data.request).toBeNull();
		expect(data.flow).toBe('consolidating');
		expect(data.finished).toBe('S-LC');
	});
});
