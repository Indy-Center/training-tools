import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database } from '$lib/server/db';
import { testDb } from '$lib/server/test-db';
import { enrollmentsTable, type InsertEnrollment } from '$lib/db/schema/enrollments';
import { rosterMembersTable } from '$lib/db/schema/roster';
import { teachersTable } from '$lib/db/schema/teachers';
import { CMS_ENV, fakeCms } from '$lib/testing/cms';
import { routeFetch } from '$lib/testing/fetch';
import { IDENTITY_ENV, identityBeside, testSession, type Reply } from '$lib/testing/identity';
import { rosterMember, seedGradesheet, seedStudent, STUDENT, TEACHER } from '$lib/testing/seed';
import { load } from './+page.server';

/**
 * `/` for a student with an open request, as each student the page is drawn
 * for: on the in-memory D1, with identity and the CMS faked at `fetch`. Every
 * person, course and lesson is made up.
 */

const ENV = { ...IDENTITY_ENV, ...CMS_ENV } as unknown as Partial<Env>;
const LIBRARY = 'https://library.flyindycenter.com';
/** A second teacher, the examiner. */
const EXAMINER = { cid: '1000002', initials: 'EX' };

let db: Database;
let cms: ReturnType<typeof fakeCms>;
let users: Record<string, Reply>;

beforeEach(() => {
	db = testDb();
	cms = fakeCms();
	users = {};
	vi.spyOn(console, 'error').mockImplementation(() => {});
	vi.stubGlobal('fetch', ((input, init) =>
		identityBeside(routeFetch(cms), { users }).fetch(input, init)) as typeof fetch);
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

/** The student and their request, with the teacher's pronouns in identity. */
async function student(request: Partial<InsertEnrollment>, pronouns: string | null = 'they/them') {
	const seeded = await seedStudent(db, { request });
	users = {
		[TEACHER.cid]: {
			sub: TEACHER.cid,
			preferred_name: null,
			operating_initials: TEACHER.initials,
			pronouns
		}
	};
	return seeded;
}

type Data = Exclude<Awaited<ReturnType<typeof load>>, void>;
type Request = NonNullable<Data['request']>;

async function visit(): Promise<Data> {
	return (await load({
		locals: { db, session: testSession({ cid: STUDENT.cid }) },
		url: new URL('https://training.test/'),
		platform: { env: ENV }
	} as unknown as Parameters<typeof load>[0])) as Data;
}

async function request(): Promise<Request> {
	const data = await visit();
	expect(data.request).not.toBeNull();
	return data.request!;
}

const IN_TRAINING = { status: 'in-training', editionId: 'x-gc-v1', editionNumber: 1 } as const;

/** X-GC-1 passed on 3 Nov; X-GC-2 not passed on 10 Nov, with a comment. */
async function twoLessons() {
	await seedGradesheet(db, { startedAt: new Date('2026-11-03T15:00:00Z') });
	await seedGradesheet(db, {
		id: 'sheet-2',
		lessonPlanId: 'plan-x-gc-2',
		planCode: 'X-GC-2',
		planTitle: 'Made-up lesson X-GC-2',
		startedAt: new Date('2026-11-10T15:00:00Z'),
		filedAt: new Date('2026-11-10T17:00:00Z'),
		result: 'not-passed',
		generalComments: 'Crossings need practice.'
	});
}

describe('/ on the waitlist', () => {
	it('gives their place, how they will be told, and no teacher or lessons', async () => {
		await db.insert(rosterMembersTable).values(rosterMember({ cid: '1000300' }));
		await db.insert(enrollmentsTable).values({
			id: 'ahead',
			cid: '1000300',
			course: 'S-GC',
			submittedName: 'Ana Ruiz',
			createdAt: new Date('2026-10-01T00:00:00Z')
		});
		await student({
			status: 'waitlist',
			teacher: null,
			notificationPreference: 'discord',
			availability: 'Weeknights after 7 PM',
			createdAt: new Date('2026-11-02T00:00:00Z')
		});

		const data = await visit();

		expect(data.flow).toBe('waitlist');
		expect(data.request).toMatchObject({
			status: 'waitlist',
			notificationPreference: 'discord',
			availability: 'Weeknights after 7 PM',
			waitlist: { ahead: 1, waiting: 2 },
			teacher: null,
			examiner: null,
			lessons: { last: null, next: null, examUrl: null, unreadable: false },
			passedLessons: false
		});
	});

	it('serves the VATUSA course dates and an email contact as they are', async () => {
		await student({
			status: 'waitlist',
			course: 'S-LC',
			teacher: null,
			notificationPreference: 'email',
			vatusaAssignedOn: '2026-11-16'
		});

		expect(await request()).toMatchObject({
			course: 'S-LC',
			notificationPreference: 'email',
			vatusaAssignedOn: '2026-11-16',
			vatusaCompletedOn: null
		});
	});
});

describe('/ in training on gradesheets', () => {
	it('gives the last lesson, then the next with its time, outline and resources', async () => {
		await student({ ...IN_TRAINING, nextLessonPlanId: 'plan-x-gc-2' });
		await twoLessons();

		const { lessons } = await request();

		expect(lessons.last).toEqual({
			id: 'sheet-2',
			code: 'X-GC-2',
			title: 'Made-up lesson X-GC-2',
			on: new Date('2026-11-10T15:00:00Z'),
			teacher: 'Sam Teacher',
			comments: 'Crossings need practice.'
		});
		expect(lessons.next).toEqual({
			code: 'X-GC-2',
			title: 'Made-up lesson X-GC-2',
			minutes: 60,
			repeat: true,
			// Titles alone, nested as the plan has them.
			outline: [{ title: 'Brief', items: [{ title: 'Runways', items: [] }] }],
			// Not the one for teachers only.
			resources: [{ title: 'Made-up chart', url: 'https://charts.example.com/xxx' }],
			libraryUrl: `${LIBRARY}/courses/X-GC/lesson-plans/plan-x-gc-2`
		});
		expect(lessons.unreadable).toBe(false);
	});

	it('gives no task information, teacher notes or teacher-only resources', async () => {
		await student({ ...IN_TRAINING, nextLessonPlanId: 'plan-x-gc-2' });
		await twoLessons();

		const served = JSON.stringify(await visit());

		for (const hidden of [
			'Issue a made-up clearance',
			'Knows the parts of a made-up clearance.',
			'Watch the readback.',
			'Five minutes at most.',
			'Talk through the airport.',
			'Made-up answer key',
			'Keep this one to yourself.',
			'Steady'
		]) {
			expect(served).not.toContain(hidden);
		}
	});

	it('takes the first plan not passed as next when no lesson has set one', async () => {
		await student({ ...IN_TRAINING, lessonPasses: { 'plan-x-gc-1': 'sheet-1' } });
		await seedGradesheet(db);

		const { lessons } = await request();

		expect(lessons.next).toMatchObject({ code: 'X-GC-2', repeat: false });
	});

	it('starts at the first plan before any lesson', async () => {
		await student(IN_TRAINING);

		const { lessons } = await request();

		expect(lessons.last).toBeNull();
		expect(lessons.next).toMatchObject({ code: 'X-GC-1', repeat: false });
	});

	it('says passed lessons are at stake once a plan is passed', async () => {
		await student({ ...IN_TRAINING, lessonPasses: { 'plan-x-gc-1': 'sheet-1' } });
		await seedGradesheet(db);

		expect((await request()).passedLessons).toBe(true);
	});

	it("names the teacher, their initials and pronouns, and never anyone's CID", async () => {
		await student({ ...IN_TRAINING, nextLessonPlanId: 'plan-x-gc-2' });
		await twoLessons();

		const data = await visit();

		expect(data.request!.teacher).toEqual({
			name: 'Sam Teacher',
			initials: 'ST',
			pronouns: 'they/them'
		});
		expect(JSON.stringify(data)).not.toContain(TEACHER.cid);
	});

	it('leaves out pronouns not set', async () => {
		await student(IN_TRAINING, null);

		expect((await request()).teacher).toEqual({
			name: 'Sam Teacher',
			initials: 'ST',
			pronouns: null
		});
	});

	it("shows the card's initials alone while identity is down", async () => {
		// Identity holds the initials, so nobody can be matched to the card's pair.
		await student(IN_TRAINING);
		users = { [TEACHER.cid]: 'down' };

		expect((await request()).teacher).toEqual({ name: null, initials: 'ST', pronouns: null });
	});

	it('serves no CID for a card that names its teacher by one', async () => {
		await student({ ...IN_TRAINING, teacher: '1000555' });

		const data = await visit();

		expect(data.request!.teacher).toBeNull();
		expect(JSON.stringify(data)).not.toContain('1000555');
	});

	it('keeps the last lesson, and has no next, while the CMS is down with no copy', async () => {
		await student({ ...IN_TRAINING, nextLessonPlanId: 'plan-x-gc-2' });
		await twoLessons();
		cms.fail('down');

		const { lessons } = await request();

		expect(lessons.last).toMatchObject({ id: 'sheet-2' });
		expect(lessons.next).toBeNull();
		expect(lessons.unreadable).toBe(true);
	});

	it('has no next once gradesheets have ended, as after Needs CATP', async () => {
		await student({ ...IN_TRAINING, gradesheetsEndedOn: '2026-11-20' });
		await twoLessons();

		const { lessons } = await request();

		expect(lessons.last).toMatchObject({ id: 'sheet-2' });
		expect(lessons.next).toBeNull();
		expect(cms.calls).toEqual([]);
	});
});

describe('/ in training without gradesheets', () => {
	it('has no lessons, and asks nothing of the CMS', async () => {
		await student({ status: 'in-training', course: 'CUSTOM' });

		const data = await visit();

		expect(data.request).toMatchObject({
			course: 'CUSTOM',
			teacher: { name: 'Sam Teacher', initials: 'ST' },
			lessons: { last: null, next: null, examUrl: null, unreadable: false }
		});
		expect(cms.calls).toEqual([]);
	});
});

describe('/ at the rating exam', () => {
	beforeEach(async () => {
		await db
			.insert(rosterMembersTable)
			.values(rosterMember({ cid: EXAMINER.cid, firstName: 'Eve', lastName: 'Examiner' }));
		await db.insert(teachersTable).values({ cid: EXAMINER.cid, roles: ['INS'] });
	});

	it('names the examiner, keeps the last lesson and links the exam in the library', async () => {
		await student({ ...IN_TRAINING, status: 'rating-exam', reInstructor: EXAMINER.initials });
		users[EXAMINER.cid] = {
			sub: EXAMINER.cid,
			preferred_name: null,
			operating_initials: EXAMINER.initials
		};
		await twoLessons();

		const data = await visit();

		expect(data.request).toMatchObject({
			status: 'rating-exam',
			examiner: { name: 'Eve Examiner', initials: 'EX', pronouns: null },
			lessons: {
				last: { id: 'sheet-2' },
				next: null,
				examUrl: `${LIBRARY}/courses/X-GC/lesson-plans/plan-x-gc-ex`
			}
		});
		expect(JSON.stringify(data)).not.toContain(EXAMINER.cid);
	});

	it('has no examiner before one is set', async () => {
		await student({ ...IN_TRAINING, status: 'rating-exam', reInstructor: null });

		expect((await request()).examiner).toBeNull();
	});
});

describe('/ at Needs CATP', () => {
	it('keeps the last lesson and offers no next', async () => {
		await student({ ...IN_TRAINING, status: 'needs-catp', gradesheetsEndedOn: '2026-11-18' });
		await twoLessons();

		const { lessons, teacher } = await request();

		expect(lessons).toMatchObject({ last: { id: 'sheet-2' }, next: null, examUrl: null });
		expect(teacher).toMatchObject({ name: 'Sam Teacher' });
	});
});

describe('/ for a request paused by a roster removal', () => {
	const removed = {
		status: 'removed',
		teacher: null,
		rosterRemovedAt: new Date('2026-10-21T16:00:00Z'),
		rosterRemovedFrom: 'waitlist',
		leftHomeAt: new Date('2026-10-20T15:00:00Z'),
		restoreBy: new Date('2026-11-19T15:00:00Z')
	} as const;

	it('off the home roster: the paused request and its date', async () => {
		await seedStudent(db, { member: { membership: 'visit' }, request: removed });

		const data = await visit();

		expect(data.flow).toBe('left-home-roster');
		expect(data.request).toMatchObject({ course: 'S-GC', restoreBy: '2026-11-19' });
	});

	it('home again: the request being restored', async () => {
		await seedStudent(db, { request: removed });

		const data = await visit();

		expect(data.flow).toBe('back-on-home-roster');
		expect(data.request).toMatchObject({ course: 'S-GC' });
	});
});
