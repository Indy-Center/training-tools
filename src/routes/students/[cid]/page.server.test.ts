import { afterEach, describe, expect, it, vi } from 'vitest';
import { enrollmentsTable } from '$lib/db/schema/enrollments';
import { certificationsTable } from '$lib/db/schema/certifications';
import { teachersTable } from '$lib/db/schema/teachers';
import { testDb } from '$lib/server/test-db';
import { IDENTITY_ENV, fakeIdentity, testSession } from '$lib/testing/identity';
import { STUDENT, TEACHER, seedStudent } from '$lib/testing/seed';
import { load } from './+page.server';
import { load as redirectLoad } from '../../certifications/[cid]/+page.server';

afterEach(() => vi.unstubAllGlobals());

const STAFF = ['training:certifications:edit'];
const ADMIN = ['training:admin'];

async function run(
	db: ReturnType<typeof testDb>,
	viewer: { cid: string; roles?: string[] },
	cid: string = STUDENT.cid,
	users = {}
) {
	vi.stubGlobal('fetch', fakeIdentity({ users }).fetch);
	return (await load({
		locals: { db, session: testSession({ cid: viewer.cid }, viewer.roles ?? []) },
		params: { cid },
		platform: { env: IDENTITY_ENV }
	} as unknown as Parameters<typeof load>[0])) as any;
}

/** A second request of the student's, newest, still on the waitlist with no card. */
const waitlisted = {
	id: 'req-2',
	cid: STUDENT.cid,
	course: 'A-GC' as const,
	status: 'waitlist' as const,
	submittedName: 'Jo Rivera',
	createdAt: new Date('2026-11-01T12:00:00Z')
};

async function seed(db: ReturnType<typeof testDb>, overrides = {}) {
	const seeded = await seedStudent(db, {
		member: { email: 'jo@example.com', ratingShort: 'S1' },
		request: { createdAt: new Date('2026-09-01T12:00:00Z') },
		...overrides
	});
	await db.insert(enrollmentsTable).values(waitlisted);
	return seeded;
}

describe('/students/[cid] load', () => {
	it('gives certification staff the whole page, with no request linked', async () => {
		const db = testDb();
		const { users } = await seed(db);
		await db
			.insert(certificationsTable)
			.values([
				{ id: 'c1', cid: STUDENT.cid, code: 'S-GC', kind: 'certification', grantBasis: 'manual' }
			] as never);

		const data = await run(db, { cid: '2000001', roles: STAFF }, STUDENT.cid, users);

		expect(data.viewer).toBe('staff');
		expect(data.person).toEqual({
			cid: STUDENT.cid,
			name: 'Jo Rivera',
			rating: 'S1',
			about: 'Home controller',
			email: 'jo@example.com'
		});
		expect(data.certification).toBe('S-GC');
		expect(data.needsReview).toBe(false);
		expect(data.endorsements.map((e: any) => e.code)).toEqual(['S-LC', 'T2-CTR']);
		expect(data.holds).toBeNull();
		expect(data.teacherPage).toBe(false);
		expect(data.enrollments).toEqual([
			{
				course: 'A-GC',
				courseName: 'Advanced Ground Control',
				status: 'waitlist',
				teacher: null,
				requestedAt: new Date('2026-11-01T12:00:00Z'),
				href: null
			},
			expect.objectContaining({
				course: 'S-GC',
				status: 'in-training',
				teacher: 'Sam Teacher',
				href: null
			})
		]);
	});

	it('links a training admin to each request with a card, and to the teacher page', async () => {
		const db = testDb();
		const { users } = await seed(db);
		await db.insert(teachersTable).values({ cid: STUDENT.cid, roles: ['MTR'] });

		const data = await run(db, { cid: '2000001', roles: ADMIN }, STUDENT.cid, users);

		expect(data.enrollments.map((e: any) => e.href)).toEqual([
			null,
			`/students/${STUDENT.cid}/enrollments/TRK-1`
		]);
		expect(data.teacherPage).toBe(true);
	});

	it('puts a request’s failed rating exam in the timeline, whatever its status', async () => {
		const db = testDb();
		const { users } = await seed(db, {
			request: {
				createdAt: new Date('2026-09-01T12:00:00Z'),
				status: 'completed',
				reFailedOn: '2026-10-10'
			}
		});

		const data = await run(db, { cid: '2000001', roles: ADMIN }, STUDENT.cid, users);

		expect(data.timeline).toEqual([
			expect.objectContaining({
				kind: 'request',
				title: 'Rating exam not passed',
				tag: 'S-GC',
				day: true,
				actor: null
			})
		]);
	});

	it('gives each request the viewer may open its timeline, with its page and its records page', async () => {
		const db = testDb();
		const { users } = await seed(db);

		const data = await run(db, { cid: '2000001', roles: ADMIN }, STUDENT.cid, users);

		// The newer request has no card yet, so no page to open.
		expect(data.requestTimelines).toEqual([
			expect.objectContaining({
				key: 'TRK-1',
				course: 'Simple Ground Control (S-GC)',
				status: 'in-training',
				href: `/students/${STUDENT.cid}/enrollments/TRK-1`,
				records: `/students/${STUDENT.cid}/enrollments/TRK-1/records`
			})
		]);
		expect(data.requestTimelines[0].steps[0]).toMatchObject({ key: 'waitlist', state: 'done' });

		// Certification staff may open no request: no timeline of one.
		const staff = await run(db, { cid: '2000001', roles: STAFF }, STUDENT.cid, users);
		expect(staff.requestTimelines).toEqual([]);
	});

	it('gives a teacher qualified on the course the timeline, requests and holds, but no email or controls', async () => {
		const db = testDb();
		const { users } = await seed(db);

		const data = await run(db, { cid: TEACHER.cid }, STUDENT.cid, users);

		expect(data.viewer).toBe('teacher');
		expect(data.person).not.toHaveProperty('email');
		expect(data).not.toHaveProperty('certifications');
		expect(data).not.toHaveProperty('endorsements');
		expect(data.holds).toEqual({ certification: null, endorsements: [] });
		expect(data.timeline).toEqual([]);
		expect(data.enrollments.map((e: any) => e.href)).toEqual([
			null,
			`/students/${STUDENT.cid}/enrollments/TRK-1`
		]);
	});

	it('lets a covering teacher in, whoever the card names', async () => {
		const db = testDb();
		const { users } = await seed(db, { request: { teacher: 'XX' } });

		expect((await run(db, { cid: TEACHER.cid }, STUDENT.cid, users)).viewer).toBe('teacher');
	});

	it('opens a Custom Training request to any teacher, with no qualification on it', async () => {
		const db = testDb();
		const { users } = await seed(db, {
			request: { course: 'CUSTOM', createdAt: new Date('2026-09-01T12:00:00Z') },
			qualification: null
		});

		const data = await run(db, { cid: TEACHER.cid }, STUDENT.cid, users);

		expect(data.viewer).toBe('teacher');
		expect(data.enrollments.map((e: any) => e.href)).toEqual([
			null,
			`/students/${STUDENT.cid}/enrollments/TRK-1`
		]);
	});

	it('is a 404 for a teacher with no qualification on a standard course', async () => {
		const db = testDb();
		await seed(db, { qualification: null });

		await expect(run(db, { cid: TEACHER.cid })).rejects.toMatchObject({ status: 404 });
	});

	it('tells staff when a held certification needs review', async () => {
		const db = testDb();
		const { users } = await seed(db);
		await db.insert(certificationsTable).values([
			{
				id: 'c1',
				cid: STUDENT.cid,
				code: 'S-GC',
				kind: 'certification',
				grantBasis: 'manual',
				needsReview: true
			}
		] as never);

		const data = await run(db, { cid: '2000001', roles: STAFF }, STUDENT.cid, users);

		expect(data.needsReview).toBe(true);
	});

	it('is a 404 for a teacher of another course', async () => {
		const db = testDb();
		await seed(db, { qualification: { code: 'A-LC' } });

		await expect(run(db, { cid: TEACHER.cid })).rejects.toMatchObject({
			status: 404,
			body: { message: 'Not found' }
		});
	});

	it('is a 404 for a teacher in training on the course, on LOA, or once the request is past training', async () => {
		for (const overrides of [
			{ qualification: { level: 'training' } },
			{ teacher: { status: 'loa' } },
			{ request: { status: 'certification-update' } }
		]) {
			const db = testDb();
			await seed(db, overrides);
			await expect(run(db, { cid: TEACHER.cid })).rejects.toMatchObject({ status: 404 });
		}
	});

	it('is a 404 for the student themselves, and for anyone else', async () => {
		const db = testDb();
		await seed(db);

		for (const cid of [STUDENT.cid, '2000009']) {
			await expect(run(db, { cid })).rejects.toMatchObject({
				status: 404,
				body: { message: 'Not found' }
			});
		}
	});

	it('is a 404 for staff on a CID with no roster row and no request', async () => {
		const db = testDb();
		await seed(db);

		await expect(run(db, { cid: '2000001', roles: STAFF }, '1999999')).rejects.toMatchObject({
			status: 404,
			body: { message: 'Not found' }
		});
	});

	it('opens for someone off the roster with a request, saying so', async () => {
		const db = testDb();
		await db.insert(enrollmentsTable).values({
			id: 'req-9',
			cid: '1000900',
			course: 'S-GC',
			status: 'removed',
			submittedName: 'Cy Visitor',
			submittedRating: 'OBS'
		});

		const data = await run(db, { cid: '2000001', roles: STAFF }, '1000900');

		expect(data.person).toEqual({
			cid: '1000900',
			name: 'Cy Visitor',
			rating: 'OBS',
			about: 'Not on the roster',
			email: null
		});
		expect(data.enrollments).toHaveLength(1);
	});
});

describe('/certifications/[cid]', () => {
	it('redirects to /students/[cid] with a 308', () => {
		expect(() => redirectLoad({ params: { cid: '1000100' } } as never)).toThrow(
			expect.objectContaining({ status: 308, location: '/students/1000100' })
		);
	});
});
