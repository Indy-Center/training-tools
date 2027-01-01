import { beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import type { Database } from '$lib/server/db';
import { testDb } from '$lib/server/test-db';
import type { InsertEnrollment } from '$lib/db/schema/enrollments';
import { rosterMembersTable } from '$lib/db/schema/roster';
import { RESULT_WORDS } from '$lib/lesson-result';
import type { LessonResult } from '$lib/passing';
import { startDraft } from '$lib/server/lessons/drafts';
import { CMS_ENV, fakeCms } from '$lib/testing/cms';
import { routeFetch } from '$lib/testing/fetch';
import {
	cookieJar,
	IDENTITY_ENV,
	identityBeside,
	testSession,
	type Reply
} from '$lib/testing/identity';
import { formEvent, loadEvent } from '$lib/testing/event';
import {
	COVER,
	seedCover,
	seedGradesheet,
	seedStudent,
	setRequest,
	STUDENT,
	TEACHER
} from '$lib/testing/seed';
import { actions, load } from './+page.server';

/**
 * `/teach`'s Teach and Resume on a student's row, on the in-memory D1 with
 * identity and the CMS faked at `fetch`. Every person is made up.
 */

const ENV = { ...IDENTITY_ENV, ...CMS_ENV } as unknown as Partial<Env>;
const NOW = new Date('2026-11-20T15:00:00Z');

let db: Database;
let users: Record<string, Reply>;

beforeEach(async () => {
	db = testDb();
	const seeded = await seedStudent(db, {
		request: { status: 'in-training', editionId: 'x-gc-v1', editionNumber: 1 }
	});
	users = seeded.users;
	vi.stubGlobal('fetch', identityBeside(routeFetch(fakeCms()), { users }).fetch);
});

type Lesson = { teach: boolean; resume: { id: string; code: string | null } | null };
type Row = { cid: string; offer: Lesson };

/** `/teach` as this teacher loads it. */
const visit = (cid: string = TEACHER.cid, url?: URL) =>
	load(loadEvent({ db, session: testSession({ cid }), env: ENV, url })) as Promise<unknown>;

async function rowFor(cid = STUDENT.cid): Promise<Lesson | undefined> {
	const data = (await visit()) as { students: Row[] };
	const offer = data.students.find((row) => row.cid === cid)?.offer;
	return offer && { teach: offer.teach, resume: offer.resume };
}

function start(code: string | null) {
	return startDraft(
		db,
		{
			enrollmentId: 'req-1',
			teacherCid: TEACHER.cid,
			setup: { planId: 'plan-x-gc-2', location: 'classroom', scenarioId: null, difficulty: null },
			editionUpdatedAt: '2026-11-01T00:00:00.000Z',
			planAsStarted: code ? { plan: { code } as never, scale: null, defaultMinimum: null } : null
		},
		NOW
	);
}

describe('/teach: after a lesson is filed', () => {
	type Filed = {
		id: string;
		plan: string;
		student: string;
		result: string;
		next: string | null;
		cardWaiting: boolean;
	} | null;

	async function filedFor(filed: string | null, cid = TEACHER.cid): Promise<Filed> {
		const url = new URL('https://training.example.com/teach');
		if (filed !== null) url.searchParams.set('filed', filed);
		const data = (await visit(cid, url)) as { filed: Filed };
		return data.filed;
	}

	it('names the gradesheet just filed: its plan, student, result and next', async () => {
		await seedGradesheet(db);
		expect(await filedFor('sheet-1')).toEqual({
			id: 'sheet-1',
			plan: 'X-GC-1',
			student: 'Jo Rivera',
			result: 'passed',
			next: 'X-GC-2',
			cardWaiting: false
		});
	});

	it('says the card hasn’t moved yet when the course it ended still owes its move', async () => {
		const SAVED = new Date('2026-11-10T16:05:00Z');
		await seedGradesheet(db, {
			endsCourse: 'rating-exam',
			cardRefusedAt: SAVED,
			cardMessage: 'Made-up refusal'
		});
		await seedGradesheet(db, { id: 'sheet-2', endsCourse: 'rating-exam', cardMovedAt: SAVED });
		await seedGradesheet(db, { id: 'sheet-3', endsCourse: 'rating-exam', cardTestAt: SAVED });

		expect(await filedFor('sheet-1')).toMatchObject({ cardWaiting: true });
		expect(await filedFor('sheet-2')).toMatchObject({ cardWaiting: false });
		expect(await filedFor('sheet-3')).toMatchObject({ cardWaiting: false });
	});

	it('names no next when none was chosen', async () => {
		await seedGradesheet(db, {
			result: 'not-passed',
			nextLessonPlanId: null,
			nextPlanCode: null,
			nextPlanTitle: null
		});
		expect(await filedFor('sheet-1')).toMatchObject({ result: 'not-passed', next: null });
	});

	it('words an incomplete lesson just filed as incomplete', async () => {
		await seedGradesheet(db, { result: 'incomplete' });
		const filed = await filedFor('sheet-1');
		expect(filed).toMatchObject({ result: 'incomplete' });
		expect(RESULT_WORDS[filed!.result as LessonResult]).toBe('incomplete');
	});

	it('says nothing without one, for one that does not exist, or for another teacher’s', async () => {
		await seedGradesheet(db, { teacherCid: '1000002' });
		expect(await filedFor(null)).toBeNull();
		expect(await filedFor('sheet-9')).toBeNull();
		expect(await filedFor('sheet-1')).toBeNull();
	});
});

describe('/teach: a lesson from a student’s row', () => {
	it('offers Teach for a gradesheet student at In Training', async () => {
		expect(await rowFor()).toEqual({ teach: true, resume: null });
	});

	it('offers Teach at Rating Exam', async () => {
		await setRequest(db, { status: 'rating-exam' });
		expect(await rowFor()).toEqual({ teach: true, resume: null });
	});

	it.each<[string, Partial<InsertEnrollment>]>([
		['with no kept edition', { editionId: null, editionNumber: null }],
		['whose gradesheets have ended', { gradesheetsEndedOn: '2026-11-01' }],
		['at Needs CATP', { status: 'needs-catp' }]
	])('offers nothing for a student %s', async (_, values) => {
		await setRequest(db, values);
		expect(await rowFor()).toEqual({ teach: false, resume: null });
	});

	it('offers Resume with the plan’s code for an open draft of theirs, instead of Teach', async () => {
		const { draft } = await start('X-GC-2');
		expect(await rowFor()).toEqual({ teach: false, resume: { id: draft.id, code: 'X-GC-2' } });
	});

	it('offers Resume where Teach no longer would: the draft stays theirs at Needs CATP', async () => {
		const { draft } = await start('X-GC-2');
		await setRequest(db, { status: 'needs-catp' });
		expect(await rowFor()).toEqual({ teach: false, resume: { id: draft.id, code: 'X-GC-2' } });
	});

	it('offers Resume with no code for a draft kept without its plan', async () => {
		const { draft } = await start(null);
		expect(await rowFor()).toEqual({ teach: false, resume: { id: draft.id, code: null } });
	});

	it('never offers another teacher’s draft', async () => {
		const cover = await seedCover(db, { initials: 'OT' });
		vi.stubGlobal(
			'fetch',
			identityBeside(routeFetch(fakeCms()), { users: { ...users, ...cover.users } }).fetch
		);
		await startDraft(
			db,
			{
				enrollmentId: 'req-1',
				teacherCid: COVER.cid,
				setup: { planId: 'plan-x-gc-2', location: 'classroom', scenarioId: null, difficulty: null },
				editionUpdatedAt: '2026-11-01T00:00:00.000Z',
				planAsStarted: null
			},
			NOW
		);
		expect(await rowFor()).toEqual({ teach: true, resume: null });
	});
});

describe('/teach: their own details', () => {
	type Own = {
		teacher: {
			studentSlots: number | null;
			availability: string | null;
			studentMessage: string | null;
		};
		records: unknown[];
	};

	const own = async (cid = TEACHER.cid) => (await visit(cid)) as Own;

	async function save(fields: Record<string, string>, cid = TEACHER.cid) {
		const jar = cookieJar();
		const result = await actions.updateProfile(
			formEvent(fields, {
				db,
				session: testSession({ cid }),
				env: ENV,
				cookies: jar.cookies,
				url: 'https://training.test/teach?/updateProfile'
			})
		);
		return { result, toasts: jar.set.map((cookie) => decodeURIComponent(cookie.value)) };
	}

	it('saves their slots, availability and message, and shows them, with their records and no Log', async () => {
		const { result, toasts } = await save({
			studentSlots: '3',
			availability: 'Weeknights',
			studentMessage: 'Book with me.'
		});
		expect(result).toEqual({ profileSaved: true });
		expect(toasts.join()).toContain('Availability and slots saved.');

		const page = await own();
		expect(page.teacher).toMatchObject({
			studentSlots: 3,
			availability: 'Weeknights',
			studentMessage: 'Book with me.'
		});
		expect(page.records).toEqual([]);
		// Their Log is for training admins, about them: never on their own page.
		expect(page).not.toHaveProperty('timeline');
	});

	it('returns a refused field’s error, with no toast', async () => {
		const { result, toasts } = await save({
			studentSlots: '99',
			availability: '',
			studentMessage: ''
		});
		expect(result).toMatchObject({
			status: 400,
			data: { profileErrors: { studentSlots: expect.any(String) } }
		});
		expect(toasts).toEqual([]);
	});

	it('sends someone who is not a teacher home, and saves nothing', async () => {
		await expect(
			save({ studentSlots: '3', availability: 'Any', studentMessage: '' }, STUDENT.cid)
		).rejects.toMatchObject({ status: 303, location: '/' });
	});
});

describe('/teach: the next lesson in the library', () => {
	it('gives the next lesson plan’s page in the library, under the request’s course', async () => {
		const data = (await visit()) as {
			students: { cid: string; course: string; next: { libraryUrl: string } | null }[];
		};
		const row = data.students.find((student) => student.cid === STUDENT.cid)!;
		expect(row.next?.libraryUrl).toBe(
			'https://library.flyindycenter.com/courses/X-GC/lesson-plans/plan-x-gc-1'
		);
	});
});

describe('/teach: how to reach a student', () => {
	type Contact = { cid: string; contactEmail: string | null; contactDiscordId: string | null };

	async function contactFor(preference: 'discord' | 'email' | null) {
		await setRequest(db, { notificationPreference: preference });
		await db
			.update(rosterMembersTable)
			.set({ email: 'student@example.test', data: { discord_id: '123456789012345678' } as never })
			.where(eq(rosterMembersTable.cid, STUDENT.cid));
		const data = (await visit()) as { students: Contact[] };
		const row = data.students.find((student) => student.cid === STUDENT.cid)!;
		return { email: row.contactEmail, discord: row.contactDiscordId };
	}

	it('gives their Discord id when they asked for Discord, and no address', async () => {
		expect(await contactFor('discord')).toEqual({ email: null, discord: '123456789012345678' });
	});

	it('gives their address when they asked for email, and no Discord id', async () => {
		expect(await contactFor('email')).toEqual({ email: 'student@example.test', discord: null });
	});

	it('gives neither when they chose no means', async () => {
		expect(await contactFor(null)).toEqual({ email: null, discord: null });
	});
});

describe('/teach: lessons open for other teachers', () => {
	async function coversFor(cid: string) {
		const data = (await visit(cid)) as { covers: unknown[] };
		return data.covers;
	}

	async function coverDraft(planCode: string | null) {
		const cover = await seedCover(db, { initials: 'OT' });
		vi.stubGlobal(
			'fetch',
			identityBeside(routeFetch(fakeCms()), { users: { ...users, ...cover.users } }).fetch
		);
		return startDraft(
			db,
			{
				enrollmentId: 'req-1',
				teacherCid: COVER.cid,
				setup: { planId: 'plan-x-gc-2', location: 'classroom', scenarioId: null, difficulty: null },
				editionUpdatedAt: '2026-11-01T00:00:00.000Z',
				planAsStarted: planCode
					? { plan: { code: planCode } as never, scale: null, defaultMinimum: null }
					: null
			},
			NOW
		);
	}

	it('lists the lesson a teacher covering has open, with whose student it is and their request', async () => {
		const { draft } = await coverDraft('X-GC-2');
		expect(await coversFor(COVER.cid)).toEqual([
			{
				draftId: draft.id,
				plan: 'X-GC-2',
				cid: STUDENT.cid,
				key: 'TRK-1',
				name: 'Jo Rivera',
				taughtBy: 'ST'
			}
		]);
	});

	it('lists none for a lesson open with their own student, or none open', async () => {
		expect(await coversFor(TEACHER.cid)).toEqual([]);
		await start('X-GC-2');
		expect(await coversFor(TEACHER.cid)).toEqual([]);
	});
});
