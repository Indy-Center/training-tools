import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { enrollmentsTable } from '$lib/db/schema/enrollments';
import { rosterMembersTable } from '$lib/db/schema/roster';
import { teacherQualificationsTable, teachersTable } from '$lib/db/schema/teachers';
import type { Database } from '$lib/server/db';
import { testDb } from '$lib/server/test-db';
import { IDENTITY_ENV, fakeIdentity, usersWithInitials } from '$lib/testing/identity';
import { announceArrivals } from './announce';

/** The rating exam's post: who it pings, by CID, and what a change to it sends. */

// Made-up people; nothing here is a real controller.
const STUDENT = '1000001';
const TEACHER = '2000001';
const EVALUATOR = '2000002';
const ANOTHER = '2000003';
const ON_LOA = '2000004';
const LEFT = '2000005';

let db: Database;

beforeEach(async () => {
	db = testDb();
	vi.spyOn(console, 'warn').mockImplementation(() => {});
	vi.spyOn(console, 'error').mockImplementation(() => {});
	vi.stubGlobal(
		'fetch',
		fakeIdentity({
			users: usersWithInitials({
				[TEACHER]: 'QX',
				[EVALUATOR]: 'QZ',
				[ANOTHER]: null,
				[ON_LOA]: 'QL',
				[LEFT]: 'QG'
			})
		}).fetch
	);

	// Migration 0010 seeds the real teacher roster; start from ours instead.
	await db.delete(teachersTable);
	await db.delete(teacherQualificationsTable);
	await db.insert(teachersTable).values([
		{ cid: TEACHER, roles: ['INS'] },
		{ cid: EVALUATOR, roles: ['INS'] },
		{ cid: ANOTHER, roles: ['INS'] },
		{ cid: ON_LOA, roles: ['INS'], status: 'loa' },
		{ cid: LEFT, roles: ['INS'], removedAt: new Date('2026-09-01T00:00:00Z') }
	]);
	await db.insert(teacherQualificationsTable).values(
		[TEACHER, EVALUATOR, ANOTHER, ON_LOA, LEFT].map((cid) => ({
			id: `q-${cid}`,
			cid,
			code: 'S-GC' as const,
			level: 'evaluator' as const,
			basis: 'manual' as const
		}))
	);
	await db.insert(rosterMembersTable).values(
		[STUDENT, TEACHER, EVALUATOR, ANOTHER, ON_LOA, LEFT].map((cid) => ({
			cid,
			firstName: 'Jo',
			lastName: cid,
			rating: 4,
			ratingShort: 'S3',
			membership: 'home' as const,
			facility: 'ZID',
			data: {} as never
		}))
	);
	await db.insert(enrollmentsTable).values({
		id: 'exam',
		cid: STUDENT,
		course: 'S-GC',
		status: 'rating-exam',
		submittedName: 'Jo Rivera',
		teacher: 'QX'
	});
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

const exam = async () =>
	(await db.query.enrollmentsTable.findFirst({ where: eq(enrollmentsTable.id, 'exam') }))!;

function fakeLarry() {
	const sent: any[] = [];
	const edits: any[] = [];
	const env = {
		...IDENTITY_ENV,
		LARRY: {
			send: async (message: any) => {
				sent.push(message);
				return { channelId: 'c1', messageId: 'm1' };
			},
			enqueueEdit: async (message: any) => void edits.push(message)
		}
	} as unknown as Partial<Env>;
	return { env, sent, edits };
}

describe('announceArrivals: the rating exam post', () => {
	it("pings the active evaluators by CID, never the student's own teacher", async () => {
		const { env, sent } = fakeLarry();

		expect(await announceArrivals(db, env)).toMatchObject({ announced: 1 });

		expect(sent).toHaveLength(1);
		expect(sent[0].mentionCids).toEqual([EVALUATOR, ANOTHER]);
		expect(sent[0].content).toBeUndefined();
	});

	it('pings nobody when the post is changed', async () => {
		const { env, sent, edits } = fakeLarry();
		await announceArrivals(db, env);
		await db
			.update(enrollmentsTable)
			.set({ reInstructor: 'QZ' })
			.where(eq(enrollmentsTable.id, 'exam'));

		expect(await announceArrivals(db, env)).toMatchObject({ examPosts: { updated: 1 } });

		expect(sent).toHaveLength(1);
		expect(edits).toHaveLength(1);
		expect(edits[0]).toMatchObject({ messageId: 'm1' });
		expect(edits[0]).not.toHaveProperty('mentionCids');
		expect(edits[0].content).toBeUndefined();
	});

	// larry throws while identity or VATUSA cannot be asked about an evaluator.
	it('leaves the exam for the next pass when larry cannot post or queue it', async () => {
		const down = async () => {
			throw new Error('identity is down');
		};
		const env = {
			...IDENTITY_ENV,
			LARRY: { send: down, enqueue: down }
		} as unknown as Partial<Env>;

		expect(await announceArrivals(db, env)).toMatchObject({ announced: 0 });
		expect((await exam()).announcedStatus).toBeNull();

		const { env: back, sent } = fakeLarry();
		expect(await announceArrivals(db, back)).toMatchObject({ announced: 1 });
		expect(sent[0].mentionCids).toEqual([EVALUATOR, ANOTHER]);
	});
});
