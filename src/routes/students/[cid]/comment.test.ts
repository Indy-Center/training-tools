import { afterEach, describe, expect, it, vi } from 'vitest';
import { testDb } from '$lib/server/test-db';
import { getComments } from '$lib/server/comments';
import { IDENTITY_ENV, cookieJar, fakeIdentity, testSession } from '$lib/testing/identity';
import { STUDENT, TEACHER, seedStudent } from '$lib/testing/seed';
import { actions, load } from './+page.server';

afterEach(() => vi.unstubAllGlobals());

const STAFF = ['training:certifications:edit'];
const ADMIN = ['training:admin'];

async function comment(
	db: ReturnType<typeof testDb>,
	viewer: { cid: string; roles?: string[] },
	text: string
) {
	const jar = cookieJar();
	const result = await (actions.comment as any)({
		locals: { db, session: testSession({ cid: viewer.cid }, viewer.roles ?? []) },
		params: { cid: STUDENT.cid },
		cookies: jar.cookies,
		request: new Request('https://training.test/students/x', {
			method: 'POST',
			body: new URLSearchParams({ comment: text })
		})
	});
	return { result, jar };
}

const refused = (promise: Promise<unknown>, status: number) =>
	expect(promise).rejects.toMatchObject({ status });

async function read(db: ReturnType<typeof testDb>, viewer: { cid: string; roles?: string[] }) {
	vi.stubGlobal('fetch', fakeIdentity({ users: {} }).fetch);
	return (await load({
		locals: { db, session: testSession({ cid: viewer.cid }, viewer.roles ?? []) },
		params: { cid: STUDENT.cid },
		platform: { env: IDENTITY_ENV }
	} as unknown as Parameters<typeof load>[0])) as any;
}

describe('/students/[cid] ?/comment', () => {
	it('saves a comment from certification staff, a training admin and a qualified teacher', async () => {
		const db = testDb();
		await seedStudent(db);

		for (const [cid, roles, text] of [
			['2000001', STAFF, 'From staff'],
			['2000002', ADMIN, 'From an admin'],
			[TEACHER.cid, [], 'From the teacher']
		] as const) {
			const { result, jar } = await comment(db, { cid, roles: [...roles] }, `  ${text}  `);
			expect(result).toEqual({ success: true });
			expect(jar.set.map((cookie) => cookie.name)).toEqual(['centerline-toasts']);
		}

		const saved = await getComments(db, STUDENT.cid);
		expect(saved.map((row) => [row.authorCid, row.text]).sort()).toEqual([
			[TEACHER.cid, 'From the teacher'],
			['2000001', 'From staff'],
			['2000002', 'From an admin']
		]);
	});

	it('is a 404 for someone who may not open the page, and saves nothing', async () => {
		const db = testDb();
		await seedStudent(db);

		await refused(comment(db, { cid: '2000009' }, 'Hello'), 404);
		await refused(comment(db, { cid: STUDENT.cid }, 'About me'), 404);
		expect(await getComments(db, STUDENT.cid)).toEqual([]);
	});

	it('is a 403 for staff on their own page', async () => {
		const db = testDb();
		await seedStudent(db);

		await refused(comment(db, { cid: STUDENT.cid, roles: STAFF }, 'About me'), 403);
		expect(await getComments(db, STUDENT.cid)).toEqual([]);
	});

	it('refuses an empty comment and one over 2000 characters', async () => {
		const db = testDb();
		await seedStudent(db);

		expect((await comment(db, { cid: '2000002', roles: ADMIN }, ' \n ')).result).toMatchObject({
			status: 400,
			data: { commentError: 'Write a comment first.' }
		});
		expect(
			(await comment(db, { cid: '2000002', roles: ADMIN }, 'a'.repeat(2001))).result
		).toMatchObject({ status: 400, data: { commentError: 'Keep this under 2000 characters.' } });
		expect(await getComments(db, STUDENT.cid)).toEqual([]);
	});
});

describe('/students/[cid] load, comments', () => {
	it('puts comments in the timeline for staff and teachers, newest first', async () => {
		const db = testDb();
		await seedStudent(db);
		await comment(db, { cid: '2000002', roles: ADMIN }, 'Noted');

		for (const viewer of [{ cid: '2000001', roles: STAFF }, { cid: TEACHER.cid }]) {
			const data = await read(db, viewer);
			expect(data.comments).toBe(true);
			expect(data.timeline[0]).toMatchObject({
				kind: 'comment',
				detail: 'Noted',
				actor: '2000002'
			});
		}
	});

	it('gives staff on their own page no comments', async () => {
		const db = testDb();
		await seedStudent(db);
		await comment(db, { cid: '2000002', roles: ADMIN }, 'Noted');

		const data = await read(db, { cid: STUDENT.cid, roles: STAFF });
		expect(data.comments).toBe(false);
		expect(data.timeline.some((entry: { kind: string }) => entry.kind === 'comment')).toBe(false);
	});
});
