import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { enrollmentsTable } from '$lib/db/schema/enrollments';
import { rosterMembersTable } from '$lib/db/schema/roster';
import { teacherQualificationsTable, teachersTable } from '$lib/db/schema/teachers';
import type { Database } from '$lib/server/db';
import { testDb } from '$lib/server/test-db';
import {
	IDENTITY_ENV,
	fakeIdentity,
	identityBeside,
	usersWithInitials
} from '$lib/testing/identity';
import { routeFetch } from '$lib/testing/fetch';
import { fakeLarry as sharedLarry } from '$lib/testing/larry';
import { fakeVatusaRecords } from '$lib/testing/vatusa';
import { announceArrivals } from './announce';
import { EXAM_WAITING } from './notices';
import { saveShares } from './training-share';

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

describe('announceArrivals: the rating exam post, by the 40% rule', () => {
	const users = usersWithInitials({
		[TEACHER]: 'QX',
		[EVALUATOR]: 'QZ',
		[ANOTHER]: null,
		[ON_LOA]: 'QL',
		[LEFT]: 'QG'
	});

	/** The student's records: the evaluator gave 3 hours on GND, their teacher 2. */
	function withRecords() {
		const vatusa = fakeVatusaRecords({
			[STUDENT]: [
				{ id: 83_001, instructor_id: Number(EVALUATOR), position: 'XXX_GND', duration: '03:00:00' },
				{ id: 83_002, instructor_id: Number(TEACHER), position: 'XXX_GND', duration: '02:00:00' }
			]
		});
		vi.stubGlobal('fetch', identityBeside(routeFetch(vatusa), { users }).fetch);
		const larry = fakeLarry();
		return { vatusa, ...larry, env: { ...larry.env, VATUSA_API_KEY: 'made-up-key' } };
	}

	it('pings the student’s teacher at 40%, and not an evaluator over it', async () => {
		const { env, sent } = withRecords();

		expect(await announceArrivals(db, env)).toMatchObject({ announced: 1 });

		expect(sent[0].mentionCids).toEqual([TEACHER, ANOTHER]);
	});

	it('pings an evaluator over 40% once a training admin allowed them, but not one who left the roster', async () => {
		await db
			.update(enrollmentsTable)
			.set({
				allowedExaminers: [EVALUATOR, LEFT].map((cid) => ({
					cid,
					by: '3000001',
					at: 1_760_000_000_000
				}))
			})
			.where(eq(enrollmentsTable.id, 'exam'));
		const { env, sent } = withRecords();

		await announceArrivals(db, env);

		expect(sent[0].mentionCids).toEqual([TEACHER, EVALUATOR, ANOTHER]);
	});

	it('uses the saved shares while VATUSA is down', async () => {
		const { env, sent, vatusa } = withRecords();
		vatusa.answer('list', 'down');
		await saveShares(
			db,
			{ id: 'exam' },
			{
				known: true,
				totalSeconds: 5,
				byTeacher: new Map([
					[EVALUATOR, 3],
					[TEACHER, 2]
				])
			},
			new Date('2026-11-20T12:00:00Z')
		);

		await announceArrivals(db, env);

		expect(sent[0].mentionCids).toEqual([TEACHER, ANOTHER]);
	});

	it('can’t tell while VATUSA is down with nothing saved: everyone but the teacher', async () => {
		const { env, sent, vatusa } = withRecords();
		vatusa.answer('list', 500);

		await announceArrivals(db, env);

		expect(sent[0].mentionCids).toEqual([EVALUATOR, ANOTHER]);
	});

	it('doesn’t ask VATUSA for Custom Training', async () => {
		await db
			.update(enrollmentsTable)
			.set({ course: 'CUSTOM' })
			.where(eq(enrollmentsTable.id, 'exam'));
		const { env, sent, vatusa } = withRecords();

		await announceArrivals(db, env);

		expect(sent[0].mentionCids).toEqual([EVALUATOR, ANOTHER]);
		expect(vatusa.calls).toEqual([]);
	});
});

describe('announceArrivals: the examiner a claim names', () => {
	const NEWER = '2000006';

	/** The exam posted, then QZ (held by two active teachers) set as its examiner. */
	async function claimedBy(held: string | null) {
		await db.insert(teachersTable).values({ cid: NEWER, roles: ['INS'] });
		await db.insert(rosterMembersTable).values({
			cid: NEWER,
			firstName: 'Nia',
			lastName: 'Newer',
			rating: 4,
			ratingShort: 'S3',
			membership: 'home' as const,
			facility: 'ZID',
			data: {} as never
		});
		vi.stubGlobal(
			'fetch',
			fakeIdentity({
				users: usersWithInitials({
					[TEACHER]: 'QX',
					[EVALUATOR]: 'QZ',
					[ANOTHER]: null,
					[ON_LOA]: 'QL',
					[LEFT]: 'QG',
					[NEWER]: 'QZ'
				})
			}).fetch
		);
		const { env, edits } = fakeLarry();
		await announceArrivals(db, env);
		await db
			.update(enrollmentsTable)
			.set({ reInstructor: 'QZ', reInstructorCid: held })
			.where(eq(enrollmentsTable.id, 'exam'));
		await announceArrivals(db, env);
		return { edits, status: (await exam()).examMessageStatus };
	}

	it('is the teacher whose CID the request holds, not the pair’s other holder', async () => {
		const { status } = await claimedBy(NEWER);

		expect(status).toBe('Claimed by Nia Newer');
	});

	it('is the pair’s current holder by value where no CID is held', async () => {
		const { status } = await claimedBy(null);

		expect(status).toBe(`Claimed by Jo ${EVALUATOR}`);
	});
});

describe('announceArrivals: the rating exam post after a claim', () => {
	const examiner = (reInstructor: string | null) =>
		db.update(enrollmentsTable).set({ reInstructor }).where(eq(enrollmentsTable.id, 'exam'));

	/** The exam posted as m1, then claimed by QZ and its post edited to say so. */
	async function claimed() {
		const larry = sharedLarry();
		const env = { ...IDENTITY_ENV, LARRY: larry.binding } as unknown as Partial<Env>;
		await announceArrivals(db, env);
		await examiner('QZ');
		await announceArrivals(db, env);
		expect((await exam()).examMessageStatus).toMatch(/^Claimed by /);
		return { env, larry };
	}

	it('posts again, pinging the evaluators, once the claim is released', async () => {
		const { env, larry } = await claimed();
		await examiner(null);

		expect(await announceArrivals(db, env)).toMatchObject({
			examPosts: { updated: 1, deleted: 0 }
		});

		expect(larry.deletes).toEqual([{ channel: 'instructor-actions', messageId: 'm1' }]);
		expect(larry.edits).toHaveLength(1);
		expect(larry.channel).toHaveLength(2);
		expect(larry.channel[1].mentionCids).toEqual([EVALUATOR, ANOTHER]);
		expect(larry.notices()[1]?.fields).toContainEqual(
			expect.objectContaining({ name: 'Status', value: EXAM_WAITING })
		);
		expect(await exam()).toMatchObject({ examMessageId: 'm2', examMessageStatus: EXAM_WAITING });
	});

	it('keeps the claimed post when larry cannot post the new one, and tries again', async () => {
		const { env, larry } = await claimed();
		await examiner(null);
		let down = true;
		larry.refuse('send', () => down);
		larry.refuse('enqueue', () => down);

		await announceArrivals(db, env);

		expect(larry.deletes).toEqual([]);
		expect(await exam()).toMatchObject({ examMessageId: 'm1' });
		expect((await exam()).examMessageStatus).toMatch(/^Claimed by /);

		down = false;
		await announceArrivals(db, env);

		expect(larry.deletes).toEqual([{ channel: 'instructor-actions', messageId: 'm1' }]);
		expect(await exam()).toMatchObject({ examMessageId: 'm2', examMessageStatus: EXAM_WAITING });
	});

	it('deletes the claimed post when the new one can only be queued, and tracks neither', async () => {
		const { env, larry } = await claimed();
		await examiner(null);
		larry.refuse('send');

		expect(await announceArrivals(db, env)).toMatchObject({ examPosts: { updated: 1 } });

		expect(larry.channel).toHaveLength(2);
		expect(larry.channel[1].mentionCids).toEqual([EVALUATOR, ANOTHER]);
		expect(larry.deletes).toEqual([{ channel: 'instructor-actions', messageId: 'm1' }]);
		expect(await exam()).toMatchObject({ examMessageId: null, examMessageStatus: null });

		// A later claim finds no post to edit.
		await examiner('QZ');
		await announceArrivals(db, env);
		expect(larry.edits).toHaveLength(1);
	});

	it('stops tracking the claimed post when there is no larry to post the new one', async () => {
		await claimed();
		await examiner(null);

		await announceArrivals(db, { ...IDENTITY_ENV } as unknown as Partial<Env>);

		expect(await exam()).toMatchObject({ examMessageId: null, examMessageStatus: null });
	});

	it('only deletes the post when the claimed exam is passed', async () => {
		const { env, larry } = await claimed();
		await db
			.update(enrollmentsTable)
			.set({ status: 'certification-update' })
			.where(eq(enrollmentsTable.id, 'exam'));

		expect(await announceArrivals(db, env)).toMatchObject({
			examPosts: { updated: 0, deleted: 1 }
		});

		expect(larry.deletes).toEqual([{ channel: 'instructor-actions', messageId: 'm1' }]);
		expect(larry.channel).toHaveLength(1);
		expect(await exam()).toMatchObject({ examMessageId: null, examMessageStatus: null });
	});

	it('edits the waiting post when the exam is claimed', async () => {
		const { larry } = await claimed();

		expect(larry.channel).toHaveLength(1);
		expect(larry.deletes).toEqual([]);
		expect(larry.edits).toHaveLength(1);
		expect(larry.edits[0]).toMatchObject({ messageId: 'm1' });
		expect(await exam()).toMatchObject({ examMessageId: 'm1' });
	});
});
