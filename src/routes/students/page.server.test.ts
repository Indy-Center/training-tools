import { describe, expect, it } from 'vitest';
import { enrollmentsTable } from '$lib/db/schema/enrollments';
import { rosterMembersTable } from '$lib/db/schema/roster';
import { certificationsTable } from '$lib/db/schema/certifications';
import { testDb } from '$lib/server/test-db';
import { ROSTER_SEARCH_LIMIT } from '$lib/server/roster';
import { rosterMember } from '$lib/testing/seed';
import { testSession } from '$lib/testing/identity';
import { load } from './+page.server';
import { load as redirectLoad } from '../certifications/+page.server';

type Roles = string[];

async function run(db: ReturnType<typeof testDb>, roles: Roles, search = '') {
	return (await load({
		locals: { db, session: testSession({ cid: '2000001' }, roles) },
		url: new URL(`https://training.test/students${search}`)
	} as unknown as Parameters<typeof load>[0])) as any;
}

const request = (cid: string, over: Record<string, unknown> = {}) => ({
	id: `req-${cid}-${over.status ?? 'x'}`,
	cid,
	course: 'S-GC' as const,
	status: 'waitlist' as const,
	submittedName: 'Pat Example',
	...over
});

describe('/students load', () => {
	it('lists the roster for certification staff', async () => {
		const db = testDb();
		await db
			.insert(rosterMembersTable)
			.values([
				rosterMember({ cid: '1000010', firstName: 'Ann', lastName: 'Able' }),
				rosterMember({ cid: '1000011', firstName: 'Bo', lastName: 'Baker', membership: 'visit' })
			]);

		const data = await run(db, ['training:certifications:edit']);

		expect(data.students.map((s: any) => [s.cid, s.membership])).toEqual([
			['1000010', 'home'],
			['1000011', 'visiting']
		]);
	});

	it('lists them for a training admin, who holds no other role', async () => {
		const db = testDb();
		await db.insert(rosterMembersTable).values(rosterMember({ cid: '1000010' }));

		expect((await run(db, ['training:admin'])).students).toHaveLength(1);
	});

	it('sends a teacher with neither role home', async () => {
		const db = testDb();
		await expect(run(db, ['training:instructor'])).rejects.toMatchObject({
			status: 303,
			location: '/'
		});
	});

	it('finds a roster member by CID and by name, and shows what they hold and their request', async () => {
		const db = testDb();
		await db
			.insert(rosterMembersTable)
			.values([
				rosterMember({ cid: '1000010', firstName: 'Ann', lastName: 'Able' }),
				rosterMember({ cid: '1000011', firstName: 'Bo', lastName: 'Baker' })
			]);
		await db.insert(certificationsTable).values([
			{ id: 'c1', cid: '1000010', code: 'S-GC', kind: 'certification', grantBasis: 'manual' },
			{ id: 'c2', cid: '1000010', code: 'S-LC', kind: 'endorsement', grantBasis: 'manual' }
		] as never);
		await db.insert(enrollmentsTable).values(request('1000010', { status: 'in-training' }));

		const byCid = await run(db, ['training:admin'], '?q=10000');
		expect(byCid.students).toHaveLength(2);
		const ann = (await run(db, ['training:admin'], '?q=Ann')).students;

		expect(ann).toEqual([
			{
				cid: '1000010',
				name: 'Ann Able',
				rating: 'S1',
				membership: 'home',
				certification: 'S-GC',
				endorsements: ['S-LC'],
				open: { course: 'S-GC', status: 'in-training' }
			}
		]);
	});

	it('finds someone off the roster with a request by CID and by name, marked as off it', async () => {
		const db = testDb();
		await db
			.insert(enrollmentsTable)
			.values(request('1000020', { status: 'completed', submittedName: 'Cy Visitor' }));

		for (const q of ['?q=1000020', '?q=Visitor']) {
			const data = await run(db, ['training:admin'], q);
			expect(data.students).toEqual([
				expect.objectContaining({
					cid: '1000020',
					name: 'Cy Visitor',
					membership: null,
					open: null
				})
			]);
		}
	});

	it('does not find an off-roster CID with no request', async () => {
		const db = testDb();
		await db.insert(rosterMembersTable).values(rosterMember({ cid: '1000010' }));

		expect((await run(db, ['training:admin'], '?q=1000099')).students).toEqual([]);
	});

	it('treats a roster member who has left as off the roster, once, when they have requests', async () => {
		const db = testDb();
		await db
			.insert(rosterMembersTable)
			.values(rosterMember({ cid: '1000030', removedAt: new Date() }));
		await db
			.insert(enrollmentsTable)
			.values([
				request('1000030', { status: 'removed', id: 'a' }),
				request('1000030', { status: 'waitlist', id: 'b' })
			]);

		const data = await run(db, ['training:admin'], '?q=1000030');

		expect(data.students).toHaveLength(1);
		expect(data.students[0]).toMatchObject({ membership: null, open: { status: 'waitlist' } });
	});

	it('keeps only those with an open request when the chip is on, and counts them either way', async () => {
		const db = testDb();
		await db
			.insert(rosterMembersTable)
			.values([rosterMember({ cid: '1000010' }), rosterMember({ cid: '1000011' })]);
		await db
			.insert(enrollmentsTable)
			.values([
				request('1000010', { status: 'in-training' }),
				request('1000011', { status: 'completed' }),
				request('1000040', { status: 'waitlist', submittedName: 'Di Off' })
			]);

		const all = await run(db, ['training:admin']);
		const open = await run(db, ['training:admin'], '?open=1');

		expect(all.students).toHaveLength(3);
		expect([all.openCount, open.openCount]).toEqual([2, 2]);
		expect(open.open).toBe(true);
		expect(open.students.map((s: any) => s.cid).sort()).toEqual(['1000010', '1000040']);
	});

	it('cuts the roster at 50 and says so', async () => {
		const db = testDb();
		// Five rows to a statement: D1 allows 100 bound parameters.
		for (let first = 0; first < ROSTER_SEARCH_LIMIT + 5; first += 5) {
			await db.insert(rosterMembersTable).values(
				Array.from({ length: 5 }, (_, i) =>
					rosterMember({
						cid: String(1100000 + first + i),
						lastName: `L${String(first + i).padStart(3, '0')}`
					})
				)
			);
		}

		const data = await run(db, ['training:admin']);

		expect(data.students).toHaveLength(ROSTER_SEARCH_LIMIT);
		expect(data.truncated).toBe(true);
		expect((await run(db, ['training:admin'], '?q=L001')).truncated).toBe(false);
	});
});

describe('/certifications', () => {
	it('redirects to /students with a 308, keeping q', () => {
		expect(() =>
			redirectLoad({ url: new URL('https://training.test/certifications?q=x') } as never)
		).toThrow(expect.objectContaining({ status: 308, location: '/students?q=x' }));
	});

	it('redirects a bare visit to /students', () => {
		expect(() =>
			redirectLoad({ url: new URL('https://training.test/certifications') } as never)
		).toThrow(expect.objectContaining({ status: 308, location: '/students' }));
	});
});
