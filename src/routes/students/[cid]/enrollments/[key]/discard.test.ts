import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database } from '$lib/server/db';
import { testDb } from '$lib/server/test-db';
import { loggedRequestEvents } from '$lib/testing/activity';
import { lessonDraftsTable } from '$lib/db/schema/lessons';
import { planAsStarted } from '$lib/lesson-draft';
import { discardDraft, saveDraft, startDraft } from '$lib/server/lessons/drafts';
import { fakeCms, fakeEdition } from '$lib/testing/cms';
import { TEST_ENV, formEvent, loadEvent, thrownBy } from '$lib/testing/event';
import { routeFetch } from '$lib/testing/fetch';
import { identityBeside, testSession, type Reply } from '$lib/testing/identity';
import { fakeBoard } from '$lib/testing/jira';
import { fakeLarry } from '$lib/testing/larry';
import {
	ADMIN,
	COVER,
	STUDENT,
	TEACHER,
	seedCover,
	seedStudent,
	setRequest
} from '$lib/testing/seed';
import { actions, load } from './+page.server';

/**
 * A training admin discarding a teacher's open lesson from the request's page:
 * its draft deleted, its teacher told, and what the page shows of open lessons.
 * On the in-memory D1 with identity, the CMS, the board and larry faked. The
 * request (`req-1`, card `TRK-1`) keeps the CMS fake's X-GC edition 1. Every
 * person is made up.
 */

const NOW = new Date('2026-12-01T15:00:00Z');
const COMMENT = 'Made-up comment the admin never sees.';

let db: Database;
let users: Record<string, Reply>;
let larry: ReturnType<typeof fakeLarry>;
let env: Partial<Env>;

beforeEach(async () => {
	db = testDb();
	vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
	const seeded = await seedStudent(db, {
		request: { status: 'in-training', editionId: 'x-gc-v1', editionNumber: 1 }
	});
	const cover = await seedCover(db);
	users = { ...seeded.users, ...cover.users };
	larry = fakeLarry();
	env = { ...TEST_ENV, LARRY: larry.binding } as unknown as Partial<Env>;
	const trk = fakeBoard({ 'TRK-1': { status: 'In Training' } });
	vi.stubGlobal('fetch', identityBeside(routeFetch(fakeCms(), trk), { users }).fetch);
});

const openIds = async () =>
	(await db.select({ id: lessonDraftsTable.id }).from(lessonDraftsTable)).map((d) => d.id).sort();

/** A lesson `teacherCid` starts on the request at `planId`, as Start keeps it. */
async function open(
	teacherCid: string = TEACHER.cid,
	planId = 'plan-x-gc-2',
	{ keepPlan = true, enrollmentId = 'req-1' } = {}
) {
	const { draft } = await startDraft(
		db,
		{
			enrollmentId,
			teacherCid,
			setup: { planId, location: 'classroom', scenarioId: null, difficulty: null },
			editionUpdatedAt: '2026-11-01T00:00:00.000Z',
			planAsStarted: keepPlan ? planAsStarted(fakeEdition(), planId) : null
		},
		new Date()
	);
	return draft;
}

/** A POST to `?/discardLesson`, by someone holding `roles`. */
function discard(
	lesson: string,
	roles: string[] = ['training:admin'],
	by: { cid: string; name: string } = ADMIN
): Promise<any> {
	return actions.discardLesson!(
		formEvent(
			{ id: 'req-1', lesson },
			{
				db,
				session: testSession(by, roles),
				env,
				params: { cid: STUDENT.cid, key: 'TRK-1' },
				url: 'https://training.test/students/1000100/enrollments/TRK-1?/discardLesson'
			}
		)
	) as Promise<any>;
}

const GONE_LESSON = {
	status: 404,
	data: { sheetError: 'That lesson has been filed or discarded. Reload the page.' }
};

describe('?/discardLesson: a training admin discards an open lesson', () => {
	it('deletes the draft and tells its teacher, with its plan and never its content', async () => {
		const draft = await open();
		await saveDraft(
			db,
			{
				id: draft.id,
				teacherCid: TEACHER.cid,
				revision: 0,
				content: { outline: {}, grades: { marks: {}, reasons: {}, comments: { t1: COMMENT } } }
			},
			NOW
		);

		const result = await discard(draft.id);

		expect(result).toEqual({
			sheetDone: 'The open lesson for Jo Rivera is discarded, and Sam Teacher has been told.'
		});
		expect(await openIds()).toEqual([]);
		expect(larry.direct.map((message) => message.cid)).toEqual([TEACHER.cid]);
		const [embed] = larry.direct[0].embeds ?? [];
		expect(embed.title).toBe('Your open lesson with Jo Rivera, X-GC-2, was discarded');
		expect(embed.url).toBe('https://training.flyindycenter.com/teach');
		expect(embed.description).toBe(
			'Pat Admin discarded the lesson you had open with Jo Rivera: X-GC-2 Made-up lesson X-GC-2. Its grades and comments are deleted, and nothing was filed.'
		);
		expect(embed.fields?.map((field) => [field.name, field.value])).toEqual([
			[
				'Student',
				`[Jo Rivera](https://training.flyindycenter.com/students/${STUDENT.cid}/enrollments/TRK-1) (${STUDENT.cid})`
			],
			['Lesson plan', 'X-GC-2 Made-up lesson X-GC-2'],
			['Discarded by', 'Pat Admin']
		]);
		expect(JSON.stringify(larry.direct)).not.toContain(COMMENT);
	});

	it('logs it on the student under the admin, with the plan and the teacher; a refusal logs nothing', async () => {
		const draft = await open();

		await discard(draft.id);
		await discard(draft.id);

		expect(await loggedRequestEvents(db)).toMatchObject([
			{
				cid: STUDENT.cid,
				event: 'lesson.discarded',
				actor: ADMIN.cid,
				detail: { note: "X-GC-2, Sam Teacher's lesson" }
			}
		]);
	});

	it('discards a lesson the teacher has saved since the page was read: it goes by the lesson, not its revision', async () => {
		const draft = await open();
		for (const revision of [0, 1]) {
			await saveDraft(
				db,
				{
					id: draft.id,
					teacherCid: TEACHER.cid,
					revision,
					content: { outline: {}, grades: { marks: {}, reasons: {}, comments: {} } }
				},
				NOW
			);
		}
		expect((await discard(draft.id)).sheetDone).toContain('is discarded');
		expect(await openIds()).toEqual([]);
	});

	it('refuses the second of two discards of one lesson, and tells its teacher once', async () => {
		const draft = await open();
		await discard(draft.id);
		expect(await discard(draft.id)).toEqual(GONE_LESSON);
		expect(larry.direct).toHaveLength(1);
	});

	it('refuses a lesson its teacher discarded or filed meanwhile', async () => {
		const draft = await open();
		await discardDraft(db, draft.id, TEACHER.cid);
		expect(await discard(draft.id)).toEqual(GONE_LESSON);
		expect(larry.direct).toEqual([]);
	});

	it('discards each of several open lessons on its own, leaving the others', async () => {
		const mine = await open(TEACHER.cid, 'plan-x-gc-2');
		const covers = await open(COVER.cid, 'plan-x-gc-1');

		expect(await discard(covers.id)).toEqual({
			sheetDone: 'The open lesson for Jo Rivera is discarded, and Kim Cover has been told.'
		});
		expect(await openIds()).toEqual([mine.id]);
		expect(larry.direct.map((message) => message.cid)).toEqual([COVER.cid]);
	});

	it('refuses another request’s lesson through this request, and deletes nothing', async () => {
		await seedStudent(db, {
			member: { cid: '1000200', firstName: 'Lee', lastName: 'Other' },
			teacher: null,
			request: { id: 'req-2', jiraIssueKey: 'TRK-2', editionId: 'x-gc-v1', editionNumber: 1 }
		});
		const others = await open(TEACHER.cid, 'plan-x-gc-1', { enrollmentId: 'req-2' });
		expect(await discard(others.id)).toEqual(GONE_LESSON);
		expect(await openIds()).toEqual([others.id]);
	});

	it('doesn’t message a teacher discarding their own lesson as admin', async () => {
		const draft = await open();
		const result = await discard(draft.id, ['training:admin'], {
			cid: TEACHER.cid,
			name: 'Sam Teacher'
		});
		expect(result).toEqual({ sheetDone: 'The open lesson for Jo Rivera is discarded.' });
		expect(larry.direct).toEqual([]);
	});

	it('discards it all the same when its teacher can’t be messaged, and says so', async () => {
		larry.refuse('enqueueDirect');
		const draft = await open();
		expect(await discard(draft.id)).toEqual({
			sheetDone: 'The open lesson for Jo Rivera is discarded, but Sam Teacher couldn’t be told.'
		});
		expect(await openIds()).toEqual([]);
	});

	it('is refused to staff who manage students, and nothing is deleted or told', async () => {
		const draft = await open();
		const refused = await thrownBy(discard(draft.id, ['training:students:manage']));
		expect(refused).toMatchObject({ status: 303, location: '/' });
		expect(await openIds()).toEqual([draft.id]);
		expect(larry.direct).toEqual([]);
	});

	it('is refused at Audit, and on a closed request', async () => {
		const draft = await open();
		await setRequest(db, { status: 'certification-update' });
		expect(await discard(draft.id)).toEqual({
			status: 409,
			data: { sheetError: 'This request is at Audit, so it can only be completed.' }
		});
		// Removed in its restore window: its lessons stay, but nothing is offered on it.
		await setRequest(db, { status: 'removed', rosterRemovedAt: NOW });
		expect(await discard(draft.id)).toEqual({
			status: 404,
			data: { sheetError: 'That request is no longer open. Reload the page.' }
		});
		expect(await openIds()).toEqual([draft.id]);
	});
});

/** The page as someone holding `roles` loads it. */
async function loadAs(roles: string[] = ['training:admin']): Promise<any> {
	return load(
		loadEvent({
			db,
			session: testSession(ADMIN, roles),
			env,
			params: { cid: STUDENT.cid, key: 'TRK-1' }
		})
	);
}

describe('the request page: open lessons', () => {
	it('shows a training admin each open lesson, its plan and teacher, oldest first, never its content', async () => {
		const mine = await open(TEACHER.cid, 'plan-x-gc-2');
		vi.setSystemTime(new Date(NOW.getTime() + 60_000));
		// Started before its plan was kept: the plan is read from the kept edition.
		const covers = await open(COVER.cid, 'plan-x-gc-1', { keepPlan: false });

		const data = await loadAs();
		expect(data.openLessons).toEqual([
			{ id: mine.id, code: 'X-GC-2', teacher: 'Sam Teacher' },
			{ id: covers.id, code: 'X-GC-1', teacher: 'Kim Cover' }
		]);
	});

	it('shows none to staff who manage students', async () => {
		await open();
		expect((await loadAs(['training:students:manage'])).openLessons).toEqual([]);
	});

	it('shows none when no lesson is open', async () => {
		expect((await loadAs()).openLessons).toEqual([]);
	});
});
