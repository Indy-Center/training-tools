import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { rosterMembersTable } from '$lib/db/schema/roster';
import { teachersTable } from '$lib/db/schema/teachers';
import { FACILITY_ID } from '$lib/config';
import type { Database } from '$lib/server/db';
import { getComments } from '$lib/server/comments';
import { testDb } from '$lib/server/test-db';
import {
	IDENTITY_ENV,
	cookieJar,
	fakeIdentity,
	testSession,
	usersWithInitials
} from '$lib/testing/identity';
import { Role } from '$lib/utils/permissions';
import { load as studentLoad } from '../../students/[cid]/+page.server';
import { actions, load } from './+page.server';

/**
 * Comments on `/teachers/{cid}`: the person's one timeline, for training admins
 * only, never for the teacher themselves. In-memory D1, identity faked at
 * `fetch`. Made-up people.
 */

const TEACHER = '1400701';
const OTHER = '1400702';
const ADMIN = '3400703';

let db: Database;

const member = (cid: string, firstName: string, lastName: string) => ({
	cid,
	firstName,
	lastName,
	rating: 5,
	ratingShort: 'C1',
	membership: 'home' as const,
	facility: FACILITY_ID,
	data: { roles: [] } as never
});

beforeEach(async () => {
	db = testDb();
	vi.spyOn(console, 'error').mockImplementation(() => {});
	vi.stubGlobal(
		'fetch',
		fakeIdentity({ users: usersWithInitials({ [TEACHER]: 'WQ', [OTHER]: 'ZD' }) }).fetch
	);
	await db.delete(teachersTable);
	await db.insert(teachersTable).values([
		{ cid: TEACHER, roles: ['MTR'], joinedAt: new Date('2026-02-01T00:00:00Z') },
		{ cid: OTHER, roles: ['INS'], joinedAt: new Date('2026-03-01T00:00:00Z') }
	]);
	await db
		.insert(rosterMembersTable)
		.values([
			member(TEACHER, 'Wren', 'Quill'),
			member(OTHER, 'Zed', 'Dorn'),
			member(ADMIN, 'Ada', 'Mins')
		]);
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

const admin = testSession({ cid: ADMIN, name: 'Ada Mins' }, [Role.ADMIN]);
const self = testSession({ cid: TEACHER, name: 'Wren Quill' });

async function comment(session: ReturnType<typeof testSession>, text: string, cid = TEACHER) {
	const jar = cookieJar();
	const result = await actions.comment({
		locals: { db, session },
		params: { cid },
		platform: { env: IDENTITY_ENV },
		cookies: jar.cookies,
		request: new Request(`https://training.test/teachers/${cid}?/comment`, {
			method: 'POST',
			body: new URLSearchParams({ comment: text })
		})
	} as unknown as Parameters<typeof actions.comment>[0]);
	return { result, jar };
}

async function read(session: ReturnType<typeof testSession>) {
	return (await load({
		locals: { db, session },
		params: { cid: TEACHER },
		platform: { env: IDENTITY_ENV }
	} as unknown as Parameters<typeof load>[0])) as Exclude<Awaited<ReturnType<typeof load>>, void>;
}

const refused = (promise: Promise<unknown>, status: number) =>
	expect(promise).rejects.toMatchObject({ status });

describe('/teachers/{cid} ?/comment', () => {
	it("saves a training admin's comment, with a toast, and shows it on the student's page too", async () => {
		const { result, jar } = await comment(admin, '  Steady on the frequency  ');

		expect(result).toEqual({ commentSaved: true });
		expect(jar.set.map((cookie) => cookie.name)).toEqual(['centerline-toasts']);
		expect(decodeURIComponent(jar.set[0].value)).toContain('Comment added.');
		const saved = await getComments(db, TEACHER);
		expect(saved.map((row) => [row.authorCid, row.text])).toEqual([
			[ADMIN, 'Steady on the frequency']
		]);

		const student = (await studentLoad({
			locals: { db, session: admin },
			params: { cid: TEACHER },
			platform: { env: IDENTITY_ENV }
		} as unknown as Parameters<typeof studentLoad>[0])) as {
			timeline: { kind: string; detail: string | null }[];
		};
		expect(student.timeline[0]).toMatchObject({
			kind: 'comment',
			detail: 'Steady on the frequency'
		});
	});

	it('is a 403 for the teacher on their own page, another teacher, and an admin on their own', async () => {
		await refused(comment(self, 'About me'), 403);
		await refused(comment(testSession({ cid: OTHER }), 'About them'), 403);
		await refused(
			comment(testSession({ cid: TEACHER }, [Role.ADMIN]), 'About me, as an admin'),
			403
		);
		expect(await getComments(db, TEACHER)).toEqual([]);
	});

	it('is a 404 for a CID that has never been on the teacher roster', async () => {
		await refused(comment(admin, 'Hello', '1400799'), 404);
		expect(await getComments(db, '1400799')).toEqual([]);
	});

	it('refuses an empty comment and one over 2000 characters', async () => {
		expect((await comment(admin, ' \n ')).result).toMatchObject({
			status: 400,
			data: { commentError: 'Write a comment first.' }
		});
		expect((await comment(admin, 'a'.repeat(2001))).result).toMatchObject({
			status: 400,
			data: { commentError: 'Keep this under 2000 characters.' }
		});
		expect(await getComments(db, TEACHER)).toEqual([]);
	});
});

describe('/teachers/{cid} load, comments', () => {
	beforeEach(async () => {
		await comment(admin, 'Noted');
	});

	it('puts comments in the timeline for a training admin', async () => {
		const data = await read(admin);

		expect(data.comments).toBe(true);
		expect(data.timeline[0]).toMatchObject({ kind: 'comment', detail: 'Noted', actor: ADMIN });
		expect(data.names[ADMIN]).toBe('Ada Mins');
	});

	it('sends the teacher who opens their own page to /teach, and another teacher home', async () => {
		await expect(read(self)).rejects.toMatchObject({ status: 303, location: '/teach' });
		await expect(read(testSession({ cid: OTHER }))).rejects.toMatchObject({
			status: 303,
			location: '/'
		});
	});
});
