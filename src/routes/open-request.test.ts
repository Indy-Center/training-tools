import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import type { Database } from '$lib/server/db';
import { gradesheetsTable } from '$lib/db/schema/gradesheets';
import { testDb } from '$lib/server/test-db';
import { enrollmentsTable, type InsertEnrollment } from '$lib/db/schema/enrollments';
import { rosterMembersTable } from '$lib/db/schema/roster';
import { teachersTable } from '$lib/db/schema/teachers';
import { courseGradesheetsTable } from '$lib/db/schema/courses';
import type { TimelineStep } from '$lib/own-timeline';
import { CMS_ENV, fakeCms, fakeEdition } from '$lib/testing/cms';
import { fakeVatusaRecords, type SeededRecord } from '$lib/testing/vatusa';
import { routeFetch } from '$lib/testing/fetch';
import { IDENTITY_ENV, identityBeside, testSession, type Reply } from '$lib/testing/identity';
import { rosterMember, seedGradesheet, seedStudent, STUDENT, TEACHER } from '$lib/testing/seed';
import { load } from './+page.server';

/**
 * `/` for a student with an open request, as each student the page is drawn
 * for: on the in-memory D1, with identity and the CMS faked at `fetch`. Every
 * person, course and lesson is made up.
 */

const ENV = {
	...IDENTITY_ENV,
	...CMS_ENV,
	VATUSA_API_KEY: 'made-up-key'
} as unknown as Partial<Env>;
const LIBRARY = 'https://library.flyindycenter.com';
/** A second teacher, the examiner. */
const EXAMINER = { cid: '1000002', initials: 'EX' };

let db: Database;
let cms: ReturnType<typeof fakeCms>;
let users: Record<string, Reply>;
let ctrs: ReturnType<typeof fakeVatusaRecords>;
/** The `COMMUNITY` binding; none unless a test binds one. */
let community: { getBio: (cid: string) => Promise<string | null> } | undefined;

beforeEach(() => {
	community = undefined;
	vi.spyOn(console, 'warn').mockImplementation(() => {});
	db = testDb();
	cms = fakeCms();
	ctrs = fakeVatusaRecords();
	users = {};
	vi.spyOn(console, 'error').mockImplementation(() => {});
	vi.spyOn(console, 'info').mockImplementation(() => {});
	// No shared cache: each load asks VATUSA.
	vi.stubGlobal('caches', undefined);
	vi.stubGlobal('fetch', ((input, init) =>
		identityBeside(routeFetch(cms, ctrs), { users }).fetch(input, init)) as typeof fetch);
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
		platform: { env: { ...ENV, COMMUNITY: community } }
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

	it('serves an email contact as it is', async () => {
		await student({
			status: 'waitlist',
			course: 'S-LC',
			teacher: null,
			notificationPreference: 'email',
			vatusaAssignedOn: '2026-11-16'
		});

		expect(await request()).toMatchObject({ course: 'S-LC', notificationPreference: 'email' });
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
			comments: 'Crossings need practice.',
			result: 'not-passed'
		});
		expect(lessons.next).toEqual({
			code: 'X-GC-2',
			title: 'Made-up lesson X-GC-2',
			minutes: 60,
			repeat: true,
			// Titles alone, nested as the plan has them.
			outline: [{ title: 'Brief', items: [{ title: 'Runways', items: [] }] }],
			// Not the one for teachers only.
			resources: [{ title: 'Made-up chart', url: 'https://charts.example.com/xxx', linked: true }],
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

	it('says passed lessons are at stake once a plan is credited, as a pass is', async () => {
		await student({ ...IN_TRAINING, creditedPlanIds: ['plan-x-gc-1'] });

		expect((await request()).passedLessons).toBe(true);
	});

	it('says none are at stake for a pass on a plan the edition no longer has', async () => {
		await student({ ...IN_TRAINING, lessonPasses: { 'plan-gone': 'sheet-1' } });

		expect((await request()).passedLessons).toBe(false);
	});

	it("names the teacher, their initials and pronouns, and never anyone's CID", async () => {
		await student({ ...IN_TRAINING, nextLessonPlanId: 'plan-x-gc-2' });
		await twoLessons();

		const data = await visit();

		expect(data.request!.teacher).toEqual({
			name: 'Sam Teacher',
			initials: 'ST',
			pronouns: 'they/them',
			bio: null
		});
		expect(JSON.stringify(data)).not.toContain(TEACHER.cid);
	});

	it('leaves out pronouns not set', async () => {
		await student(IN_TRAINING, null);

		expect((await request()).teacher).toEqual({
			name: 'Sam Teacher',
			initials: 'ST',
			pronouns: null,
			bio: null
		});
	});

	it("shows the card's initials alone while identity is down", async () => {
		// Identity holds the initials, so nobody can be matched to the card's pair.
		await student(IN_TRAINING);
		users = { [TEACHER.cid]: 'down' };

		expect((await request()).teacher).toEqual({
			name: null,
			initials: 'ST',
			pronouns: null,
			bio: null
		});
	});

	describe("the teacher's bio", () => {
		it("is community-website's for the teacher's CID, line breaks kept, and the CID stays out of the data", async () => {
			await student(IN_TRAINING);
			const asked: string[] = [];
			community = {
				getBio: async (cid) => {
					asked.push(cid);
					return 'I teach on weeknights.\n\nAsk me anything.';
				}
			};

			const data = await visit();

			expect(asked).toEqual([TEACHER.cid]);
			expect(data.request!.teacher).toMatchObject({
				bio: 'I teach on weeknights.\n\nAsk me anything.'
			});
			expect(JSON.stringify(data)).not.toContain(TEACHER.cid);
		});

		it('is null for a teacher with none', async () => {
			await student(IN_TRAINING);
			community = { getBio: async () => null };

			expect((await request()).teacher).toMatchObject({ name: 'Sam Teacher', bio: null });
		});

		it('leaves the panel without it, and logs, when the call fails', async () => {
			await student(IN_TRAINING);
			community = {
				getBio: async () => {
					throw new Error('community-website is down');
				}
			};

			expect((await request()).teacher).toMatchObject({ name: 'Sam Teacher', bio: null });
			expect(console.error).toHaveBeenCalledWith(
				expect.stringContaining('bio'),
				'community-website is down'
			);
		});

		it('leaves the panel without it, and logs, when nothing answers in 2 seconds', async () => {
			await student(IN_TRAINING);
			community = { getBio: () => new Promise(() => {}) };
			vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
			try {
				const shown = request();
				await vi.advanceTimersByTimeAsync(2000);

				expect(await shown).toMatchObject({ teacher: { name: 'Sam Teacher', bio: null } });
				expect(console.error).toHaveBeenCalledWith(
					expect.stringContaining('bio'),
					expect.stringContaining('2 seconds')
				);
			} finally {
				vi.useRealTimers();
			}
		});

		it('is null with no binding, and the rest of the panel is as it was', async () => {
			await student(IN_TRAINING);

			expect((await request()).teacher).toEqual({
				name: 'Sam Teacher',
				initials: 'ST',
				pronouns: 'they/them',
				bio: null
			});
		});

		it('is not asked for when the card names no teacher a CID can be found for', async () => {
			await student({ ...IN_TRAINING, teacher: '1000555' });
			const getBio = vi.fn(async () => 'Not theirs');
			community = { getBio };

			expect((await request()).teacher).toBeNull();
			expect(getBio).not.toHaveBeenCalled();
		});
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

describe('/: your training request', () => {
	/** Each step as `key:state`. */
	const shape = (r: Request) => r.timeline.map((step: TimelineStep) => `${step.key}:${step.state}`);
	const JOINED = new Date('2026-10-01T16:00:00Z');

	/** X-GC-1 passed on 3 Nov, filed with VATUSA as record 701; X-GC-2 not passed on 10 Nov. */
	async function lessons() {
		await seedGradesheet(db, { startedAt: new Date('2026-11-03T15:00:00Z'), vatusaRecordId: 701 });
		await seedGradesheet(db, {
			id: 'sheet-2',
			lessonPlanId: 'plan-x-gc-2',
			planCode: 'X-GC-2',
			planTitle: 'Made-up lesson X-GC-2',
			startedAt: new Date('2026-11-10T15:00:00Z'),
			filedAt: new Date('2026-11-10T17:00:00Z'),
			lines: [
				{
					taskId: 'plan-x-gc-2-t1',
					number: '1.1',
					name: 'Issue a made-up clearance',
					required: true,
					mark: { position: 1, number: 1, label: 'Unsure' },
					reason: null,
					comment: ''
				}
			],
			result: 'not-passed'
		});
	}

	/** The student's records on VATUSA: the first lesson's, a live session, and an exam. */
	function records(): SeededRecord[] {
		return [
			{ id: 701, session_date: '2026-11-03 15:00:00' },
			{ id: 702, session_date: '2026-11-05 23:00:00', location: 1 },
			{ id: 703, session_date: '2026-11-06 23:00:00', ots_status: 2 }
		];
	}

	it('on the waitlist of a course that is on: the current edition’s plans to come', async () => {
		cms.publish(fakeEdition({ course: { code: 'S-GC' } }));
		await db
			.insert(courseGradesheetsTable)
			.values({ course: 'S-GC', switchedOn: true, changedBy: '1000009', changedAt: JOINED });
		await student({ status: 'waitlist', teacher: null, createdAt: JOINED });

		const r = await request();

		expect(shape(r)).toEqual([
			'waitlist:done',
			'teacher:current',
			'plan:plan-s-gc-1:upcoming',
			'plan:plan-s-gc-2:upcoming',
			'exam:upcoming',
			'complete:upcoming'
		]);
		expect(r.timeline[0].date).toBe('2026-10-01');
		expect(r.timeline[2].label).toBe('S-GC-1 Made-up lesson S-GC-1');
		expect(ctrs.calls).toEqual([]);
	});

	it('on the waitlist of a course that is off: one Training step, nothing read', async () => {
		cms.publish(fakeEdition({ course: { code: 'S-GC' } }));
		await student({ status: 'waitlist', teacher: null, createdAt: JOINED });

		expect(shape(await request())).toEqual([
			'waitlist:done',
			'teacher:current',
			'training:upcoming',
			'exam:upcoming',
			'complete:upcoming'
		]);
		expect(cms.calls).toEqual([]);
	});

	it('in training on gradesheets: a line per lesson and record by date, then next', async () => {
		await student({
			...IN_TRAINING,
			createdAt: JOINED,
			teacherAssignedOn: '2026-10-20',
			nextLessonPlanId: 'plan-x-gc-2',
			lessonPasses: { 'plan-x-gc-1': 'sheet-1' }
		});
		await lessons();
		ctrs = fakeVatusaRecords({ [STUDENT.cid]: records() });

		const r = await request();

		expect(shape(r)).toEqual([
			'waitlist:done',
			'teacher:done',
			'lesson:sheet-1:done',
			'record:702:note',
			'lesson:sheet-2:unmet',
			'plan:plan-x-gc-2:current',
			'exam:upcoming',
			'complete:upcoming'
		]);
		expect(r.timeline[1].date).toBe('2026-10-20');
		expect(r.timeline.slice(2, 5)).toMatchObject([
			{ date: '2026-11-03', link: { href: '/gradesheets/sheet-1', text: 'Gradesheet' } },
			{ label: 'Network monitoring', date: '2026-11-05' },
			{ label: 'X-GC-2 Made-up lesson X-GC-2', said: 'not passed' }
		]);
		expect(r.timeline[5]).toMatchObject({ label: 'X-GC-2 Made-up lesson X-GC-2' });
	});

	it('shows a voided lesson as voided, and counts it for nothing', async () => {
		await student({
			...IN_TRAINING,
			createdAt: JOINED,
			nextLessonPlanId: 'plan-x-gc-2',
			lessonPasses: {}
		});
		await lessons();
		await db
			.update(gradesheetsTable)
			.set({ voidedAt: JOINED, voidedByCid: '1000900', voidWrongStudent: false })
			.where(eq(gradesheetsTable.id, 'sheet-1'));
		ctrs = fakeVatusaRecords({ [STUDENT.cid]: records() });

		const r = await request();

		expect(r.timeline.find((step: TimelineStep) => step.key === 'lesson:sheet-1')).toMatchObject({
			state: 'cancelled',
			said: 'voided',
			link: { href: '/gradesheets/sheet-1', text: 'Gradesheet' }
		});
		// Its record is still VATUSA's own to delete; it is not listed a second time.
		expect(shape(r)).not.toContain('record:701:note');
		expect(r.lessons.last).toMatchObject({ id: 'sheet-2' });
	});

	it('has no line, and no record, for a lesson filed for the wrong student', async () => {
		await student({ ...IN_TRAINING, createdAt: JOINED, nextLessonPlanId: 'plan-x-gc-2' });
		await lessons();
		await db
			.update(gradesheetsTable)
			.set({ voidedAt: JOINED, voidedByCid: '1000900', voidWrongStudent: true })
			.where(eq(gradesheetsTable.id, 'sheet-1'));
		ctrs = fakeVatusaRecords({ [STUDENT.cid]: records() });

		const r = await request();

		expect(
			shape(r).filter((key: string) => key.includes('sheet-1') || key.includes('701'))
		).toEqual([]);
		expect(shape(r)).toContain('lesson:sheet-2:unmet');
	});

	it('leaves VATUSA’s lines out, and nothing else, while it can’t be read', async () => {
		await student({
			...IN_TRAINING,
			createdAt: JOINED,
			nextLessonPlanId: 'plan-x-gc-2',
			lessonPasses: { 'plan-x-gc-1': 'sheet-1' }
		});
		await lessons();
		ctrs = fakeVatusaRecords({ [STUDENT.cid]: records() });
		ctrs.answer('list', 'down');

		expect(shape(await request())).toEqual([
			'waitlist:done',
			'teacher:done',
			'lesson:sheet-1:done',
			'lesson:sheet-2:unmet',
			'plan:plan-x-gc-2:current',
			'exam:upcoming',
			'complete:upcoming'
		]);
	});

	it('gives the Training step while the CMS is down with no copy', async () => {
		await student({ ...IN_TRAINING, createdAt: JOINED, nextLessonPlanId: 'plan-x-gc-2' });
		await lessons();
		cms.fail('down');

		expect(shape(await request())).toEqual([
			'waitlist:done',
			'teacher:done',
			'training:current',
			'exam:upcoming',
			'complete:upcoming'
		]);
		expect(ctrs.calls).toEqual([]);
	});

	it('keeps the lessons listed after Needs CATP', async () => {
		await student({
			...IN_TRAINING,
			status: 'needs-catp',
			createdAt: JOINED,
			gradesheetsEndedOn: '2026-11-18',
			lessonPasses: { 'plan-x-gc-1': 'sheet-1' }
		});
		await lessons();

		expect(shape(await request())).toEqual([
			'waitlist:done',
			'teacher:done',
			'lesson:sheet-1:done',
			'lesson:sheet-2:unmet',
			'plan:plan-x-gc-2:upcoming',
			'catp:current',
			'exam:upcoming',
			'complete:upcoming'
		]);
	});

	it('at Needs CATP: the rating exam not passed, on the day the card keeps', async () => {
		await student({
			...IN_TRAINING,
			status: 'needs-catp',
			createdAt: JOINED,
			gradesheetsEndedOn: '2026-11-18',
			reFailedOn: '2026-11-18'
		});
		await lessons();

		const r = await request();

		expect(shape(r).slice(-5)).toEqual([
			'plan:plan-x-gc-2:upcoming',
			'exam-failed:unmet',
			'catp:current',
			'exam:upcoming',
			'complete:upcoming'
		]);
		expect(r.timeline.find((step: TimelineStep) => step.key === 'exam-failed')).toMatchObject({
			label: 'Rating exam not passed',
			said: 'not passed',
			date: '2026-11-18'
		});
	});

	it('names the examiner at the rating exam', async () => {
		await db
			.insert(rosterMembersTable)
			.values(rosterMember({ cid: EXAMINER.cid, firstName: 'Eve', lastName: 'Examiner' }));
		await db.insert(teachersTable).values({ cid: EXAMINER.cid, roles: ['INS'] });
		await student({ status: 'rating-exam', reInstructor: EXAMINER.initials, createdAt: JOINED });
		users[EXAMINER.cid] = {
			sub: EXAMINER.cid,
			preferred_name: null,
			operating_initials: EXAMINER.initials
		};

		const r = await request();

		expect(shape(r)).toEqual([
			'waitlist:done',
			'teacher:done',
			'training:done',
			'exam:current',
			'complete:upcoming'
		]);
		expect(r.timeline[3].detail).toBe('Examiner: Eve Examiner');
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

	it.each([
		['off the home roster', 'visit', 'left-home-roster'],
		['home again', 'home', 'back-on-home-roster']
	] as const)('%s: reads no bio, as no teacher panel is drawn', async (_when, membership, flow) => {
		const getBio = vi.fn(async () => 'Made-up bio.');
		community = { getBio };
		({ users } = await seedStudent(db, {
			member: { membership },
			request: { ...removed, teacher: TEACHER.initials, rosterRemovedFrom: 'in-training' }
		}));

		const data = await visit();

		expect(data.flow).toBe(flow);
		expect(getBio).not.toHaveBeenCalled();
		expect(data.request?.teacher?.bio ?? null).toBeNull();
	});
});
