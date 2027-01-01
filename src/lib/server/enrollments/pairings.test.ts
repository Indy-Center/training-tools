import { beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import type { GroupPost, GroupPostResult } from '@indy-center/indy-larry-worker';
import { enrollmentsTable } from '$lib/db/schema/enrollments';
import { rosterMembersTable } from '$lib/db/schema/roster';
import { teachersTable } from '$lib/db/schema/teachers';
import { FACILITY_ID } from '$lib/config';
import type { Database } from '$lib/server/db';
import { testDb } from '$lib/server/test-db';
import { InitialsUnavailable } from '$lib/server/teachers';
import { IDENTITY_ENV, fakeIdentity, usersWithInitials, type Reply } from '$lib/testing/identity';
import { fakeLarry } from '$lib/testing/larry';
import { announcePairings } from './pairings';

// Made-up people; nothing here is a real controller.
const TEACHER = '1000100';
const STUDENT = '1000201';
const AFTERNOON = new Date('2026-10-07T18:00:00Z');

const person = (cid: string, first: string, last: string) => ({
	cid,
	firstName: first,
	lastName: last,
	rating: 4,
	ratingShort: 'S3',
	membership: 'home' as const,
	facility: FACILITY_ID,
	data: { flag_nameprivacy: false, roles: [] } as never
});

/**
 * larry answering each post with the next of `answers`; `posts` is every post
 * it was handed, whatever it answered.
 */
function larryAnswering(...answers: GroupPostResult[]) {
	const larry = fakeLarry({ groupAnswers: answers });
	const env = { ...IDENTITY_ENV, LARRY: larry.binding } as unknown as Partial<Env>;
	return {
		env,
		larry,
		get posts() {
			return larry.calls
				.filter((call) => call.method === 'postToGroup')
				.map((call) => call.request as GroupPost);
		}
	};
}

async function announced(db: Database) {
	const row = await db.query.enrollmentsTable.findFirst({
		where: eq(enrollmentsTable.cid, STUDENT)
	});
	return row?.announcedTeacher ?? null;
}

describe('announcePairings', () => {
	let db: Database;

	const identity = (users: Record<string, Reply>) =>
		vi.stubGlobal('fetch', fakeIdentity({ users }).fetch);

	beforeEach(async () => {
		db = testDb();
		// Migration 0010 seeds the real teacher roster; start from ours instead.
		await db.delete(teachersTable);
		await db
			.insert(rosterMembersTable)
			.values([person(TEACHER, 'Joanna', 'Rivera'), person(STUDENT, 'Ann', 'Lee')]);
		await db
			.insert(teachersTable)
			.values({ cid: TEACHER, roles: ['MTR'], studentMessage: 'Book with me' });
		identity(usersWithInitials({ [TEACHER]: 'JR' }));
		await db.insert(enrollmentsTable).values({
			id: 'e1',
			cid: STUDENT,
			course: 'S-GC',
			status: 'in-training',
			submittedName: 'Ann Lee',
			teacher: 'JR',
			availability: '<@999999999999999999> **weekends**'
		});
	});

	it("posts in the teacher's group, mentioning both, with no Discord markup", async () => {
		const larry = larryAnswering('posted');

		const result = await announcePairings(db, larry.env, AFTERNOON);

		expect(result).toEqual({ pending: 1, announced: 1 });
		expect(larry.posts).toHaveLength(1);
		const [post] = larry.posts;
		expect(post.source).toBe('training');
		expect(post.key).toBe(`teacher:${TEACHER}`);
		expect(post.mention).toEqual([TEACHER, STUDENT]);
		expect(post.notice.title).toBe('Good afternoon Ann Lee and Joanna Rivera');
		expect(post.notice.fields).toContainEqual({
			name: 'Course',
			value: 'Simple Ground Control (S-GC)'
		});
		expect(post.notice.fields).toContainEqual({
			name: 'From Joanna Rivera',
			value: 'Book with me'
		});
		// What the student typed is passed on as they typed it: larry escapes it.
		expect(post.notice.fields).toContainEqual({
			name: 'Student Availability',
			value: '<@999999999999999999> **weekends**'
		});
		const written = [post.notice.title, post.notice.body].join('\n');
		expect(written).not.toMatch(/<@|\*\*|\]\(</);
		expect(await announced(db)).toBe('JR');
	});

	it.each(['no-room', 'not-live'] as const)(
		'leaves it unannounced on %s, and a later pass posts it',
		async (answer) => {
			const larry = larryAnswering(answer, 'posted');

			expect(await announcePairings(db, larry.env, AFTERNOON)).toEqual({
				pending: 1,
				announced: 0
			});
			expect(await announced(db)).toBeNull();

			expect(await announcePairings(db, larry.env, AFTERNOON)).toEqual({
				pending: 1,
				announced: 1
			});
			expect(larry.posts).toHaveLength(2);
			expect(await announced(db)).toBe('JR');
		}
	);

	it('leaves it unannounced when larry cannot be reached', async () => {
		const { env, larry } = larryAnswering();
		larry.refuse('postToGroup', () => true, 'unreachable');

		expect(await announcePairings(db, env, AFTERNOON)).toEqual({ pending: 1, announced: 0 });
		expect(await announced(db)).toBeNull();
	});

	it('posts nothing for a teacher who is not on the teacher roster', async () => {
		await db.update(teachersTable).set({ removedAt: new Date('2026-10-01T00:00:00Z') });
		const larry = larryAnswering();

		expect(await announcePairings(db, larry.env, AFTERNOON)).toEqual({ pending: 1, announced: 0 });
		expect(larry.posts).toHaveLength(0);
	});

	it("posts in the older teacher's group when a newer teacher holds the card's pair too", async () => {
		const NEWER = '1000101';
		await db
			.insert(teachersTable)
			.values({ cid: NEWER, roles: ['MTR'], joinedAt: new Date('2030-01-01T00:00:00Z') });
		identity(usersWithInitials({ [TEACHER]: 'JR', [NEWER]: 'JR' }));
		const larry = larryAnswering('posted');

		await announcePairings(db, larry.env, AFTERNOON);

		expect(larry.posts.map((post) => post.key)).toEqual([`teacher:${TEACHER}`]);
	});

	it("stops, claiming nothing, while a teacher's initials can't be read", async () => {
		identity({ [TEACHER]: 500 });
		const larry = larryAnswering('posted');

		await expect(announcePairings(db, larry.env, AFTERNOON)).rejects.toBeInstanceOf(
			InitialsUnavailable
		);
		expect(larry.posts).toHaveLength(0);
		expect(await announced(db)).toBeNull();
	});
});
