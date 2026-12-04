import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import type { Database } from '$lib/server/db';
import { testDb } from '$lib/server/test-db';
import { findCourse } from '$lib/courses';
import { courseGradesheetsTable } from '$lib/db/schema/courses';
import { enrollmentsTable, type InsertEnrollment } from '$lib/db/schema/enrollments';
import { isGradesheetStudent } from '$lib/gradesheet-student';
import { CmsError } from '$lib/server/cms';
import { JIRA_FIELDS } from '$lib/server/jira/fields';
import { TEACHER_FIELD } from '$lib/server/jira/status';
import { CMS_ENV, fakeCms, fakeEdition } from '$lib/testing/cms';
import { routeFetch } from '$lib/testing/fetch';
import {
	IDENTITY_ENV,
	identityBeside,
	testSession,
	usersWithInitials
} from '$lib/testing/identity';
import {
	JIRA_BASE_URL,
	JIRA_ENV,
	TRK_STATUSES,
	fakeBoard,
	type BoardCard
} from '$lib/testing/jira';
import { fakeLarry } from '$lib/testing/larry';
import { seedStudent } from '$lib/testing/seed';
import { recordAndAlert } from '$lib/server/job-health';
import { runScheduledJobs } from '$lib/server/scheduled';
import { POST as webhook } from '../../../routes/api/jira/webhook/+server';
import { actions as waitlistActions } from '../../../routes/waitlist/+page.server';
import { fillOwedEditions, getKeptEdition } from './edition';
import { importBoardIssues } from './import';
import { sweepEnrollmentStatuses } from './status-sync';

/**
 * Keeping a student's edition, through each place a card read is applied: the
 * webhook, the sweep, the read-back after an assign, and the board import; and
 * the job that fills an owed one. In-memory D1; TRK, the CMS and identity
 * faked at `fetch`. Every person, key and edition is made up.
 */

/** 10:00 at the facility on 2026-11-12. */
const NOW = new Date('2026-11-12T15:00:00.000Z');
const TODAY = '2026-11-12';
const minutes = (n: number) => new Date(NOW.getTime() + n * 60_000);

const KEY = 'TRK-7301';
const STUDENT = '9871101';
const COURSE = 'A-GC';
const ENV = { ...JIRA_ENV, ...IDENTITY_ENV, ...CMS_ENV } as unknown as Env;

const edition = (number = 1) => fakeEdition({ course: { code: COURSE }, version: { number } });

let db: Database;

beforeEach(() => {
	db = testDb();
	vi.spyOn(console, 'log').mockImplementation(() => {});
	vi.spyOn(console, 'warn').mockImplementation(() => {});
	vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

async function switchCourse(on: boolean, course = COURSE) {
	const row = { switchedOn: on, changedBy: '9871199', changedAt: NOW };
	await db
		.insert(courseGradesheetsTable)
		.values({ course, ...row })
		.onConflictDoUpdate({ target: courseGradesheetsTable.course, set: row });
}

async function addRequest(overrides: Partial<InsertEnrollment> = {}) {
	await db.insert(enrollmentsTable).values({
		id: 'req-7301',
		cid: STUDENT,
		course: COURSE,
		status: 'waitlist',
		submittedName: 'Wren Calloway',
		jiraIssueKey: KEY,
		...overrides
	});
}

const request = async (id = 'req-7301') =>
	(await db.query.enrollmentsTable.findFirst({ where: eq(enrollmentsTable.id, id) }))!;

const teacher = (initials: string | null) => (initials ? { value: initials } : null);

/** A card at `status`, with `Teacher` set to these initials. */
const card = (status: string, initials: string | null = null, fields = {}): BoardCard => ({
	status,
	fields: { [TEACHER_FIELD]: teacher(initials), ...fields }
});

/** TRK holding `cards` and the CMS holding `editions`, behind one `fetch`. */
function services(cards: Record<string, BoardCard>, editions = [edition()]) {
	const trk = fakeBoard(cards, { now: NOW, options: { [TEACHER_FIELD]: ['QV', 'QW'] } });
	const cms = fakeCms({ editions });
	vi.stubGlobal('fetch', identityBeside(routeFetch(trk, cms), { users: {} }).fetch);

	const issue = (key: string) => `${JIRA_BASE_URL}/rest/api/3/issue/${key}`;
	return {
		trk,
		cms,
		/** Someone sets `Teacher` on the board. */
		setTeacher: (initials: string | null, key = KEY) =>
			trk.fetch(issue(key), {
				method: 'PUT',
				body: JSON.stringify({ fields: { [TEACHER_FIELD]: teacher(initials) } })
			}),
		/** Someone moves the card on the board. */
		move: (status: (typeof TRK_STATUSES)[number], key = KEY) =>
			trk.fetch(`${issue(key)}/transitions`, {
				method: 'POST',
				body: JSON.stringify({ transition: { id: String(11 + TRK_STATUSES.indexOf(status)) } })
			})
	};
}

const sweep = (now = NOW, env = ENV) => sweepEnrollmentStatuses(db, env, now);

const KEPT_1 = { editionId: 'a-gc-v1', editionNumber: 1, editionOwedAt: null };
const NONE = { editionId: null, editionNumber: null, editionOwedAt: null };

describe('keeping the edition when the sweep reads a card', () => {
	it('keeps the current edition the first time the card is In Training with a teacher', async () => {
		await addRequest();
		await switchCourse(true);
		services({ [KEY]: card('In Training', 'QV') }, [edition(1), edition(2)]);

		await sweep();

		expect(await request()).toMatchObject({
			status: 'in-training',
			teacher: 'QV',
			editionId: 'a-gc-v2',
			editionNumber: 2,
			editionOwedAt: null
		});
		expect(isGradesheetStudent(await request())).toBe(true);
	});

	it('keeps none while the course is switched off, or was never switched', async () => {
		await addRequest();
		await addRequest({ id: 'req-7302', jiraIssueKey: 'TRK-7302', course: 'S-LC' });
		await switchCourse(false);
		const { cms } = services({
			[KEY]: card('In Training', 'QV'),
			'TRK-7302': card('In Training', 'QV')
		});

		await sweep();

		expect(await request()).toMatchObject({ status: 'in-training', ...NONE });
		expect(await request('req-7302')).toMatchObject({ status: 'in-training', ...NONE });
		expect(isGradesheetStudent(await request())).toBe(false);
		expect(cms.calls).toEqual([]);
	});

	it('keeps none for a student already mid-course when the switch goes on', async () => {
		await addRequest({ status: 'in-training', teacher: 'QV' });
		await switchCourse(true);
		const { cms } = services({ [KEY]: card('In Training', 'QV') });

		await sweep();

		expect(await request()).toMatchObject(NONE);
		expect(cms.calls).toEqual([]);
	});

	it('keeps none on a change of teacher', async () => {
		await addRequest({ status: 'in-training', teacher: 'QV' });
		await switchCourse(true);
		services({ [KEY]: card('In Training', 'QW') });

		await sweep();

		expect(await request()).toMatchObject({ teacher: 'QW', ...NONE });
	});

	it('keeps none on a return from Needs CATP, even with no teacher until then', async () => {
		await addRequest({ status: 'needs-catp', teacher: null });
		await switchCourse(true);
		services({ [KEY]: card('In Training', 'QV') });

		await sweep();

		expect(await request()).toMatchObject({ status: 'in-training', teacher: 'QV', ...NONE });
	});

	it('keeps none once gradesheets have ended for the request, whatever came between', async () => {
		await addRequest({ status: 'waitlist', teacher: null, gradesheetsEndedOn: '2026-10-30' });
		await switchCourse(true);
		services({ [KEY]: card('In Training', 'QV') });

		await sweep();

		expect(await request()).toMatchObject({ gradesheetsEndedOn: '2026-10-30', ...NONE });
	});

	it('keeps none on a restore: a card moved out of Removed', async () => {
		await addRequest({
			status: 'removed',
			teacher: null,
			rosterRemovedAt: new Date('2026-11-01T12:00:00Z'),
			rosterRemovedFrom: 'in-training'
		});
		await switchCourse(true);
		services({ [KEY]: card('In Training', 'QV') });

		await sweep();

		expect(await request()).toMatchObject({ status: 'in-training', teacher: 'QV', ...NONE });
	});

	it('waits for the teacher when the card reaches In Training without one', async () => {
		await addRequest();
		await switchCourse(true);
		const { setTeacher } = services({ [KEY]: card('In Training') });

		await sweep();
		expect(await request()).toMatchObject({ status: 'in-training', teacher: null, ...NONE });

		await setTeacher('QV');
		await sweep(minutes(10));
		expect(await request()).toMatchObject({ teacher: 'QV', ...KEPT_1 });
	});

	it('keeps it for good: a new teacher, the waitlist, the switch off, a newer edition', async () => {
		await addRequest();
		await switchCourse(true);
		const { cms, setTeacher, move } = services({ [KEY]: card('In Training', 'QV') });
		await sweep();
		expect(await request()).toMatchObject(KEPT_1);

		await setTeacher('QW');
		await sweep(minutes(10));
		expect(await request()).toMatchObject({ teacher: 'QW', ...KEPT_1 });

		await move('Waitlist');
		await setTeacher(null);
		await sweep(minutes(20));
		expect(await request()).toMatchObject({ status: 'waitlist', teacher: null, ...KEPT_1 });

		await switchCourse(false);
		cms.publish(edition(2));
		await switchCourse(true);
		await setTeacher('QV');
		await move('In Training');
		await sweep(minutes(30));
		expect(await request()).toMatchObject({ status: 'in-training', teacher: 'QV', ...KEPT_1 });
	});
});

describe('teacher assigned and gradesheets end, read with the card', () => {
	it("keeps the card's Teacher Assigned", async () => {
		await addRequest();
		services({
			[KEY]: card('In Training', 'QV', { [JIRA_FIELDS.teacherAssigned]: '2026-11-03' })
		});

		await sweep();

		expect((await request()).teacherAssignedOn).toBe('2026-11-03');
	});

	it("keeps the facility day of the move when the card's is empty at that read", async () => {
		await addRequest();
		services({ [KEY]: card('In Training', 'QV') });

		// 03:30 UTC on the 13th is still the 12th at the facility.
		await sweep(new Date('2026-11-13T03:30:00.000Z'));

		expect((await request()).teacherAssignedOn).toBe(TODAY);
	});

	it('keeps the first value when the card later says another', async () => {
		await addRequest({ status: 'in-training', teacher: 'QV', teacherAssignedOn: '2026-11-03' });
		services({
			[KEY]: card('In Training', 'QV', { [JIRA_FIELDS.teacherAssigned]: '2026-11-09' })
		});

		await sweep();

		expect((await request()).teacherAssignedOn).toBe('2026-11-03');
	});

	it('fills an open request that has none at its next read, and leaves a closed one empty', async () => {
		await addRequest({ status: 'rating-exam', teacher: 'QV' });
		await addRequest({ id: 'req-7302', jiraIssueKey: 'TRK-7302', status: 'in-training' });
		const assigned = { [JIRA_FIELDS.teacherAssigned]: '2026-09-14' };
		services({
			[KEY]: card('Rating Exam', 'QV', assigned),
			'TRK-7302': card('Completed', 'QV', assigned)
		});

		await sweep();

		expect((await request()).teacherAssignedOn).toBe('2026-09-14');
		expect(await request('req-7302')).toMatchObject({
			status: 'completed',
			teacherAssignedOn: null
		});
	});

	it('does not date a read that moves nothing into In Training', async () => {
		await addRequest({ status: 'in-training', teacher: 'QV' });
		services({ [KEY]: card('In Training', 'QV') });

		await sweep();

		expect((await request()).teacherAssignedOn).toBeNull();
	});

	it('ends gradesheets the day the card is read at Needs CATP, for good', async () => {
		await addRequest({ status: 'rating-exam', teacher: 'QV', ...KEPT_1 });
		const { move } = services({ [KEY]: card('Needs CATP', 'QV') });

		await sweep();
		expect(await request()).toMatchObject({ gradesheetsEndedOn: TODAY, ...KEPT_1 });

		await move('In Training');
		await sweep(new Date('2026-11-20T15:00:00.000Z'));
		await move('Rating Exam');
		await move('Needs CATP');
		await sweep(new Date('2026-11-27T15:00:00.000Z'));
		expect(await request()).toMatchObject({
			status: 'needs-catp',
			gradesheetsEndedOn: TODAY,
			...KEPT_1
		});
	});

	it('has no end date for a request never read at Needs CATP', async () => {
		await addRequest();
		services({ [KEY]: card('In Training', 'QV') });

		await sweep();

		expect((await request()).gradesheetsEndedOn).toBeNull();
	});
});

describe('when the CMS cannot be read at the read that keeps the edition', () => {
	it('marks the request as owed with no copy kept, and the job fills the edition current by then', async () => {
		await addRequest();
		await switchCourse(true);
		const { cms } = services({ [KEY]: card('In Training', 'QV') });
		cms.fail('down');

		const result = await sweep();

		expect(result).toMatchObject({ read: 1, updated: 1, complete: true });
		expect(await request()).toMatchObject({
			status: 'in-training',
			editionId: null,
			editionNumber: null,
			editionOwedAt: NOW
		});
		expect(isGradesheetStudent(await request())).toBe(false);

		// Still down: the job says so, and the request stays owed.
		expect(await fillOwedEditions(db, ENV, minutes(10))).toEqual({
			owed: 1,
			filled: 0,
			noEdition: 0,
			unreadable: 1,
			unreadableSince: minutes(10)
		});
		expect((await request()).editionOwedAt).toEqual(NOW);

		// Switching off meanwhile does not cancel it.
		await switchCourse(false);
		cms.publish(edition(2));
		cms.recover();

		expect(await fillOwedEditions(db, ENV, minutes(20))).toEqual({
			owed: 1,
			filled: 1,
			noEdition: 0,
			unreadable: 0
		});
		expect(await request()).toMatchObject({
			editionId: 'a-gc-v2',
			editionNumber: 2,
			editionOwedAt: null
		});
	});

	it('keeps the edition from its copy when one is kept, whatever its age', async () => {
		await addRequest();
		await addRequest({ id: 'req-7302', jiraIssueKey: 'TRK-7302', cid: '9871102' });
		await switchCourse(true);
		const { cms, setTeacher, move } = services({
			[KEY]: card('In Training', 'QV'),
			'TRK-7302': card('Waitlist')
		});
		await sweep();
		expect(await request()).toMatchObject(KEPT_1);

		cms.fail(503);
		await setTeacher('QW', 'TRK-7302');
		await move('In Training', 'TRK-7302');
		await sweep(new Date('2027-11-12T15:00:00.000Z'));

		expect(await request('req-7302')).toMatchObject({ teacher: 'QW', ...KEPT_1 });
	});

	it('marks the request as owed while the CMS settings are unset', async () => {
		await addRequest();
		await switchCourse(true);
		const { cms } = services({ [KEY]: card('In Training', 'QV') });

		await sweep(NOW, { ...JIRA_ENV, ...IDENTITY_ENV } as unknown as Env);

		expect(await request()).toMatchObject({ editionId: null, editionOwedAt: NOW });
		expect(cms.calls).toEqual([]);
	});

	it('is not marked again once owed: a change of teacher leaves the mark as it was', async () => {
		await addRequest();
		await switchCourse(true);
		const { cms, setTeacher } = services({ [KEY]: card('In Training', 'QV') });
		cms.fail('down');
		await sweep();

		await setTeacher('QW');
		await sweep(minutes(10));

		expect(await request()).toMatchObject({ teacher: 'QW', editionId: null, editionOwedAt: NOW });
	});
});

describe('the owed editions job', () => {
	it('is quiet, and asks the CMS nothing, when no request is owed an edition', async () => {
		await addRequest({ status: 'in-training', teacher: 'QV', ...KEPT_1 });
		await addRequest({ id: 'req-7302', jiraIssueKey: 'TRK-7302' });
		const { cms } = services({});

		expect(await fillOwedEditions(db, ENV, NOW)).toBeNull();
		expect(cms.calls).toEqual([]);
	});

	it('reads each course once, and fills only the requests owed one', async () => {
		const owed = { status: 'in-training', teacher: 'QV', editionOwedAt: NOW } as const;
		await addRequest(owed);
		await addRequest({ id: 'req-7302', jiraIssueKey: 'TRK-7302', cid: '9871102', ...owed });
		await addRequest({ id: 'req-7303', jiraIssueKey: 'TRK-7303', cid: '9871103' });
		const { cms } = services({}, [edition(1), edition(2)]);

		expect(await fillOwedEditions(db, ENV, minutes(10))).toEqual({
			owed: 2,
			filled: 2,
			noEdition: 0,
			unreadable: 0
		});

		expect(cms.calls.map((call) => call.path)).toEqual(['/api/courseware/courses/A-GC/current']);
		for (const id of ['req-7301', 'req-7302']) {
			expect(await request(id)).toMatchObject({
				editionId: 'a-gc-v2',
				editionNumber: 2,
				editionOwedAt: null
			});
		}
		expect(await request('req-7303')).toMatchObject(NONE);
		expect(await fillOwedEditions(db, ENV, minutes(20))).toBeNull();
	});

	it('fills the courses it can read, and counts the one it cannot without failing', async () => {
		const owed = { status: 'in-training', teacher: 'QV', editionOwedAt: NOW } as const;
		await addRequest(owed);
		await addRequest({ id: 'req-7302', jiraIssueKey: 'TRK-7302', course: 'S-LC', ...owed });
		const { cms } = services({}, [
			edition(),
			fakeEdition({ course: { code: 'S-LC' }, version: { number: 4 } })
		]);
		cms.fail('down', (call) => call.key === COURSE);

		expect(await fillOwedEditions(db, ENV, NOW)).toEqual({
			owed: 2,
			filled: 1,
			noEdition: 0,
			unreadable: 1,
			unreadableSince: NOW
		});

		expect(await request()).toMatchObject({ editionId: null, editionOwedAt: NOW });
		expect(await request('req-7302')).toMatchObject({
			editionId: 's-lc-v4',
			editionNumber: 4,
			editionOwedAt: null
		});
	});

	it('leaves a request owed, and says so once a day, when its course has no published edition', async () => {
		await addRequest({ status: 'in-training', teacher: 'QV', editionOwedAt: NOW });
		services({}, []);
		const said = { owed: 1, filled: 0, noEdition: 1, unreadable: 0 };

		expect(await fillOwedEditions(db, ENV, minutes(10))).toEqual(said);
		expect(await request()).toMatchObject({ editionId: null, editionOwedAt: NOW });

		expect(await fillOwedEditions(db, ENV, minutes(20))).toBeNull();
		expect(await fillOwedEditions(db, ENV, minutes(10 + 24 * 60 - 10))).toBeNull();
		expect(await fillOwedEditions(db, ENV, minutes(10 + 24 * 60))).toEqual(said);
		expect(await fillOwedEditions(db, ENV, minutes(20 + 24 * 60))).toBeNull();
	});

	it('counts from the first run that could not read the CMS, and starts again once it can', async () => {
		const owed = { status: 'in-training', teacher: 'QV', editionOwedAt: NOW } as const;
		await addRequest(owed);
		const { cms } = services({}, []);
		cms.fail('down');

		await fillOwedEditions(db, ENV, minutes(10));
		expect(await fillOwedEditions(db, ENV, minutes(50))).toMatchObject({
			unreadable: 1,
			unreadableSince: minutes(10)
		});

		cms.recover();
		expect(await fillOwedEditions(db, ENV, minutes(60))).toMatchObject({ noEdition: 1 });

		cms.fail('down');
		expect(await fillOwedEditions(db, ENV, minutes(80))).toMatchObject({
			unreadableSince: minutes(80)
		});
		await expect(fillOwedEditions(db, ENV, minutes(139))).resolves.toMatchObject({
			unreadable: 1
		});
	});

	it('fails once the CMS has been unreadable for an hour, so the tech team is told once', async () => {
		await addRequest({ status: 'in-training', teacher: 'QV', editionOwedAt: NOW });
		await addRequest({
			id: 'req-7302',
			jiraIssueKey: 'TRK-7302',
			cid: '9871102',
			status: 'in-training',
			teacher: 'QW',
			editionOwedAt: NOW
		});
		const larry = fakeLarry();
		const env = { ...ENV, LARRY: larry.binding } as unknown as Env;
		const { cms } = services({});
		cms.fail('down');
		const run = (at: number) =>
			runScheduledJobs(
				[
					{
						name: 'owed editions',
						description: 'As scheduled.',
						run: async () => fillOwedEditions(db, env, minutes(at))
					}
				],
				(r) => recordAndAlert(db, env, r)
			);

		await expect(run(10)).resolves.toBeUndefined();
		await expect(run(60)).resolves.toBeUndefined();
		expect(larry.channel).toHaveLength(0);

		await expect(run(70)).rejects.toThrow(
			'The CMS has been unreadable since 2026-11-12T15:10:00.000Z: 2 of 2 requests are still owed an edition'
		);
		await expect(run(80)).rejects.toBeInstanceOf(CmsError);
		expect(larry.channel).toHaveLength(1);
		expect(larry.channel[0].embeds?.[0].title).toBe('Background job failing: owed editions');

		cms.recover();
		await expect(run(90)).resolves.toBeUndefined();
		expect(larry.channel).toHaveLength(2);
		expect(larry.channel[1].embeds?.[0].title).toBe('Background job recovered: owed editions');
	});
});

describe('keeping the edition when the webhook delivers a card', () => {
	const SECRET = 'made-up-edition-webhook-secret';

	/** Jira delivers the card In Training with this teacher. */
	async function deliver(initials: string, updated = '2026-11-12T10:00:00.000-0500') {
		const body = JSON.stringify({
			webhookEvent: 'jira:issue_updated',
			issue: {
				key: KEY,
				fields: { status: { name: 'In Training' }, [TEACHER_FIELD]: { value: initials }, updated }
			}
		});
		const pending: Promise<unknown>[] = [];
		const response = await webhook({
			request: new Request('https://training.test/api/jira/webhook', {
				method: 'POST',
				body,
				headers: {
					'x-hub-signature': `sha256=${createHmac('sha256', SECRET).update(body).digest('hex')}`
				}
			}),
			locals: { db },
			platform: {
				env: { ...IDENTITY_ENV, ...CMS_ENV, JIRA_WEBHOOK_SECRET: SECRET },
				ctx: { waitUntil: (work: Promise<unknown>) => pending.push(work) }
			}
		} as unknown as Parameters<typeof webhook>[0]);
		// Everything left for after the response, and whatever that leaves in turn.
		for (let done = 0; done < pending.length; done++) await pending[done];
		return response.status;
	}

	it('keeps the current edition on a first assignment', async () => {
		await addRequest();
		await switchCourse(true);
		services({});

		expect(await deliver('QV')).toBe(204);

		expect(await request()).toMatchObject({ status: 'in-training', teacher: 'QV', ...KEPT_1 });
		expect((await request()).teacherAssignedOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
	});

	it('keeps none while the course is off, and none on a later change of teacher once it is on', async () => {
		await addRequest();
		const { cms } = services({});

		await deliver('QV');
		await switchCourse(true);
		await deliver('QW', '2026-11-12T10:05:00.000-0500');

		expect(await request()).toMatchObject({ teacher: 'QW', ...NONE });
		expect(cms.calls).toEqual([]);
	});

	it('answers 204 and marks the request as owed when the CMS is down, and the job fills it', async () => {
		await addRequest();
		await switchCourse(true);
		const { cms } = services({});
		cms.fail('down');

		expect(await deliver('QV')).toBe(204);
		expect(await request()).toMatchObject({ status: 'in-training', editionId: null });
		expect((await request()).editionOwedAt).not.toBeNull();

		cms.recover();
		expect(await fillOwedEditions(db, ENV, minutes(10))).toMatchObject({ owed: 1, filled: 1 });
		expect(await request()).toMatchObject(KEPT_1);
	});
});

describe('keeping the edition at the read-back after a teacher is assigned here', () => {
	const admin = testSession({ cid: '9871190', name: 'Indra Vale' }, ['training:students:manage']);

	async function assign(env: Env) {
		const body = new FormData();
		body.set('id', 'req-1');
		body.set('teacher', '9871150');
		return waitlistActions.assignTeacher!({
			locals: { db, session: admin },
			platform: { env },
			request: new Request('http://localhost/waitlist?/assignTeacher', { method: 'POST', body })
		} as unknown as Parameters<NonNullable<typeof waitlistActions.assignTeacher>>[0]);
	}

	async function seed() {
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(NOW);
		const { users } = await seedStudent(db, {
			member: { cid: STUDENT, firstName: 'Wren', lastName: 'Calloway' },
			teacher: { cid: '9871150', initials: 'QV' },
			request: {
				course: COURSE,
				status: 'waitlist',
				teacher: null,
				jiraIssueKey: KEY,
				vatusaAssignedOn: '2026-10-01',
				vatusaCompletedOn: '2026-10-08',
				announcedStatus: 'waitlist'
			}
		});
		const trk = fakeBoard(
			{ [KEY]: card('Waitlist') },
			{ now: NOW, options: { [TEACHER_FIELD]: ['QV', 'QW'] } }
		);
		const cms = fakeCms({ editions: [edition()] });
		vi.stubGlobal('fetch', identityBeside(routeFetch(trk, cms), { users }).fetch);
		return { trk, cms };
	}

	it('keeps the current edition, and the day', async () => {
		const { trk } = await seed();
		await switchCourse(true);

		const result = await assign(ENV);

		expect(result).toEqual({ sheetDone: 'Teacher assigned for Wren Calloway.' });
		expect(trk.card(KEY)?.status).toBe('In Training');
		expect(await request('req-1')).toMatchObject({
			status: 'in-training',
			teacher: 'QV',
			teacherAssignedOn: TODAY,
			...KEPT_1
		});
	});

	it('keeps none while the course is off', async () => {
		const { cms } = await seed();

		await assign(ENV);

		expect(await request('req-1')).toMatchObject({ status: 'in-training', ...NONE });
		expect(cms.calls).toEqual([]);
	});

	it('still assigns, and marks the request as owed, when the CMS is down', async () => {
		const { cms } = await seed();
		await switchCourse(true);
		cms.fail('down');

		const result = await assign(ENV);

		expect(result).toEqual({ sheetDone: 'Teacher assigned for Wren Calloway.' });
		expect(await request('req-1')).toMatchObject({
			status: 'in-training',
			teacher: 'QV',
			editionId: null,
			editionOwedAt: NOW
		});
	});
});

describe('keeping the edition when the board import reads a card', () => {
	/** A card staff filed by hand for the student, as the import reads it. */
	const filed = (status: string, initials: string | null, fields = {}): BoardCard =>
		card(status, initials, {
			created: '2026-11-10T09:00:00.000-0500',
			summary: 'Wren Calloway – Made-up course',
			[JIRA_FIELDS.course]: { id: findCourse(COURSE)!.jiraOptionId },
			[JIRA_FIELDS.cid]: STUDENT,
			[JIRA_FIELDS.name]: 'Wren Calloway',
			[JIRA_FIELDS.waitlisted]: '2026-11-10',
			...fields
		});

	const imported = async () =>
		(await db.query.enrollmentsTable.findFirst({ where: eq(enrollmentsTable.jiraIssueKey, KEY) }))!;

	it('keeps the current edition for a card inserted already In Training with a teacher', async () => {
		await switchCourse(true);
		services({ [KEY]: filed('In Training', 'QV') });

		expect(await importBoardIssues(db, ENV, NOW)).toMatchObject({ imported: 1 });

		expect(await imported()).toMatchObject({
			status: 'in-training',
			teacher: 'QV',
			teacherAssignedOn: TODAY,
			gradesheetsEndedOn: null,
			...KEPT_1
		});
	});

	it("keeps the card's Teacher Assigned for one it inserts", async () => {
		services({
			[KEY]: filed('In Training', 'QV', { [JIRA_FIELDS.teacherAssigned]: '2026-11-04' })
		});

		await importBoardIssues(db, ENV, NOW);

		expect(await imported()).toMatchObject({ teacherAssignedOn: '2026-11-04', ...NONE });
	});

	it('keeps none while the course is off, with no teacher, or on the waitlist', async () => {
		await switchCourse(true, 'S-LC');
		const { cms } = services({
			[KEY]: filed('In Training', 'QV'),
			'TRK-7302': filed('In Training', null, { [JIRA_FIELDS.cid]: '9871102' }),
			'TRK-7303': filed('Waitlist', 'QV', { [JIRA_FIELDS.cid]: '9871103' })
		});
		await importBoardIssues(db, ENV, NOW);
		expect(await imported()).toMatchObject(NONE);

		await switchCourse(true);
		const rows = await db.select().from(enrollmentsTable);
		expect(rows).toHaveLength(3);
		for (const row of rows) expect(row).toMatchObject(NONE);
		expect(rows.find((row) => row.status === 'waitlist')?.teacherAssignedOn).toBeNull();
		expect(cms.calls).toEqual([]);
	});

	it('ends gradesheets for a card inserted at Needs CATP, and leaves a closed one empty', async () => {
		await switchCourse(true);
		const assigned = { [JIRA_FIELDS.teacherAssigned]: '2026-10-02' };
		services({
			[KEY]: filed('Needs CATP', 'QV', assigned),
			'TRK-7302': filed('Completed', 'QV', { ...assigned, [JIRA_FIELDS.cid]: '9871102' })
		});

		await importBoardIssues(db, ENV, NOW);

		expect(await imported()).toMatchObject({
			status: 'needs-catp',
			teacherAssignedOn: '2026-10-02',
			gradesheetsEndedOn: TODAY,
			...NONE
		});
		const closed = await db.query.enrollmentsTable.findFirst({
			where: eq(enrollmentsTable.jiraIssueKey, 'TRK-7302')
		});
		expect(closed).toMatchObject({
			status: 'completed',
			teacherAssignedOn: null,
			gradesheetsEndedOn: null
		});
	});

	it('keeps the edition for an unfiled request it adopts, whose card is In Training with a teacher', async () => {
		await addRequest({ jiraIssueKey: null });
		await switchCourse(true);
		services({ [KEY]: filed('In Training', 'QV') });

		expect(await importBoardIssues(db, ENV, NOW)).toMatchObject({ adopted: 1, imported: 0 });

		expect(await request()).toMatchObject({
			jiraIssueKey: KEY,
			status: 'in-training',
			teacher: 'QV',
			...KEPT_1
		});
	});

	it('marks the inserted request as owed when the CMS is down, and the job fills it', async () => {
		await switchCourse(true);
		const { cms } = services({ [KEY]: filed('In Training', 'QV') });
		cms.fail('down');

		expect(await importBoardIssues(db, ENV, NOW)).toMatchObject({ imported: 1 });
		expect(await imported()).toMatchObject({ editionId: null, editionOwedAt: NOW });

		cms.recover();
		await fillOwedEditions(db, ENV, minutes(10));
		expect(await imported()).toMatchObject(KEPT_1);
	});
});

describe('reading the edition a request kept', () => {
	it('reads it from the CMS by its id, not the current one', async () => {
		await addRequest({ status: 'in-training', teacher: 'QV', ...KEPT_1 });
		const { cms } = services({}, [edition(1), edition(2)]);

		const kept = await getKeptEdition(ENV, db, await request(), NOW);

		expect(kept?.version).toMatchObject({ id: 'a-gc-v1', number: 1 });
		expect(cms.calls.map(({ read, key }) => ({ read, key }))).toEqual([
			{ read: 'edition', key: 'a-gc-v1' }
		]);
	});

	it('is null, and asks nothing, for a request with no edition', async () => {
		await addRequest();
		const { cms } = services({});

		expect(await getKeptEdition(ENV, db, await request(), NOW)).toBeNull();
		expect(cms.calls).toEqual([]);
	});
});
