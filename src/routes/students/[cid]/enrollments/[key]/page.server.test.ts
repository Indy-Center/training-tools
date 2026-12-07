import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { testDb } from '$lib/server/test-db';
import { JIRA_FIELDS } from '$lib/server/jira/fields';
import type { InsertEnrollment } from '$lib/db/schema/enrollments';
import {
	IDENTITY_ENV,
	identityBeside,
	testSession,
	usersWithInitials
} from '$lib/testing/identity';
import { JIRA_ENV, fakeBoard } from '$lib/testing/jira';
import { routeFetch } from '$lib/testing/fetch';
import {
	NEWER_TEACHER,
	STUDENT,
	TEACHER,
	seedGradesheet,
	seedSharedPair,
	seedStudent
} from '$lib/testing/seed';
import { saveShares } from '$lib/server/enrollments/training-share';
import { fakeVatusaRecords, type SeededRecord } from '$lib/testing/vatusa';
import { describeNamedActions } from '$lib/testing/named-actions';
import { actions, load } from './+page.server';
import { load as loadRecords } from './records/+page.server';
import { load as redirectLoad } from '../../../../admin/cards/[issueKey]/+page.server';

/**
 * `/students/[cid]/enrollments/[key]`: one request, its card read live, its
 * records narrowed to it, and `/waitlist`'s actions while it is open. Jira,
 * VATUSA and identity are faked at `fetch`.
 */

const ADMIN = ['training:admin'];
const VIEWER = '2000088';
const ENV = { ...JIRA_ENV, ...IDENTITY_ENV, VATUSA_API_KEY: 'made-up-key' };
const NOW = new Date('2026-10-20T18:00:00Z');

/** The student's records: one in the request's window on its positions, and three not. */
const RECORDS = {
	[STUDENT.cid]: [
		{ id: 71, session_date: '2026-10-05 23:00:00', position: 'XXX_GND' },
		{ id: 72, session_date: '2026-09-01 22:00:00', position: 'XXX_GND' },
		{ id: 73, session_date: '2026-10-06 22:00:00', position: 'XXX_TWR' },
		{ id: 74, session_date: '2026-10-07 22:00:00', position: 'YYY_GND', facility_id: 'ZXX' }
	]
};

beforeEach(() => {
	vi.useFakeTimers({ toFake: ['Date'], now: NOW });
	vi.spyOn(console, 'info').mockImplementation(() => {});
	vi.spyOn(console, 'error').mockImplementation(() => {});
	vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.useRealTimers();
	vi.restoreAllMocks();
});

async function setUp(
	request: Partial<InsertEnrollment> = {},
	records: Record<string, SeededRecord[]> = RECORDS
) {
	const db = testDb();
	const { users } = await seedStudent(db, {
		request: {
			createdAt: new Date('2026-10-01T12:00:00Z'),
			statusSince: new Date('2026-10-03T12:00:00Z'),
			availability: 'Weeknights after 2300Z.',
			notificationPreference: 'discord',
			...request
		}
	});
	const trk = fakeBoard({
		'TRK-1': { status: 'In Training', fields: { [JIRA_FIELDS.reAttempts]: 2 } }
	});
	const ctrs = fakeVatusaRecords(records);
	vi.stubGlobal('fetch', identityBeside(routeFetch(trk, ctrs), { users }).fetch);
	return { db, trk, ctrs };
}

async function run(
	db: ReturnType<typeof testDb>,
	{
		roles = ADMIN,
		cid = STUDENT.cid as string,
		key = 'TRK-1',
		env = ENV as Record<string, string>,
		page = load as (event: never) => unknown
	} = {}
) {
	return (await page({
		locals: { db, session: testSession({ cid: VIEWER }, roles) },
		params: { cid, key },
		platform: { env }
	} as never)) as any;
}

/** The request's records page, where its training records are. */
const runRecords = (db: ReturnType<typeof testDb>, options: Parameters<typeof run>[1] = {}) =>
	run(db, { ...options, page: loadRecords as (event: never) => unknown });

async function refusal(promise: Promise<unknown>) {
	try {
		await promise;
	} catch (thrown) {
		return thrown as { status: number; body?: { message: string }; location?: string };
	}
	throw new Error('expected the load to refuse');
}

describe('/students/[cid]/enrollments/[key] load', () => {
	it('gives a training admin the request, its card and its actions', async () => {
		const { db } = await setUp();
		const data = await run(db);

		expect(data.person).toEqual({ cid: STUDENT.cid, name: 'Jo Rivera', pronouns: null });
		expect(data.viewer).toBe('admin');
		expect(data.offer).toBeNull();
		expect(data.request).toMatchObject({
			key: 'TRK-1',
			course: 'S-GC',
			status: 'in-training',
			closed: false,
			teacher: 'Sam Teacher',
			examiner: null,
			availability: 'Weeknights after 2300Z.',
			contact: 'Discord message'
		});
		expect(data.card.reAttempts).toBe(2);
		expect(data.jiraError).toBeNull();
		expect(data.jiraUrl).toBe('https://jira.test/browse/TRK-1');
		expect(data.row).toMatchObject({ id: 'req-1', status: 'in-training' });
		expect(data).not.toHaveProperty('comments');
	});

	it.each([
		['the held CID’s teacher and examiner', NEWER_TEACHER.cid, 'Nia Newer'],
		['the pair’s first holder where no CID is held', null, 'Sam Teacher']
	])('names %s when two teachers share a pair', async (_, held, name) => {
		const db = testDb();
		const { users } = await seedSharedPair(db, {
			teacherCid: held,
			reInstructor: TEACHER.initials,
			reInstructorCid: held,
			status: 'rating-exam'
		});
		vi.stubGlobal(
			'fetch',
			identityBeside(routeFetch(fakeBoard({ 'TRK-1': { status: 'Rating Exam' } })), { users }).fetch
		);

		const data = await run(db);

		expect(data.request).toMatchObject({ teacher: name, examiner: name });
	});

	it("gives Enrollment details the card's fields and the reasons an admin may choose, reading no comments", async () => {
		const { db, trk } = await setUp();
		trk.card('TRK-1')!.fields[JIRA_FIELDS.trainingCompleted] = '2026-10-04';

		const data = await run(db);

		expect(data.card).toMatchObject({
			status: 'In Training',
			dates: { trainingCompleted: '2026-10-04', reCompleted: null }
		});
		expect(data.stages[0]).toEqual({ name: 'In Training', audit: false, removal: false });
		expect(data.stages.map((stage: { name: string }) => stage.name)).not.toContain('Completed');
		expect(data.removalReasons).toEqual([
			{ name: 'no-response', label: 'No response' },
			{ name: 'not-eligible', label: 'Not eligible' },
			{ name: 'duplicate', label: 'Duplicate or mistake' },
			{ name: 'other', label: 'Other' }
		]);
		expect(trk.calls.filter((call) => call.rest === '/comment')).toEqual([]);
	});

	it('says Jira isn’t set up, with no form, without Jira', async () => {
		const { db, trk } = await setUp();
		const { JIRA_USER_EMAIL: _email, JIRA_API_TOKEN: _token, ...env } = ENV;

		const data = await run(db, { env });
		expect(data.card).toBeNull();
		expect(data.stages).toEqual([]);
		expect(data.jiraError).toBe(
			"Couldn't read TRK-1 from Jira: Jira isn't configured for this app."
		);
		expect(trk.calls).toEqual([]);
	});

	it('lists what a held card is missing', async () => {
		const { db } = await setUp({
			status: 'certification-update',
			certificationHold: 're-instructor,re-completed'
		});

		expect((await run(db)).hold).toEqual(['RE Instructor', 'RE Completed']);
	});

	it('narrows the records to the request: its days, its positions, Indy Center', async () => {
		const { db } = await setUp();
		const data = await runRecords(db, { roles: ['training:students:manage'] });

		expect(data.records.map((record: any) => record.id)).toEqual([71]);
		expect(data.lead).toEqual({ types: ['DEL', 'GND'], from: '2026-10-01', to: null });
	});

	it('loads both pages, with no records, when VATUSA is down', async () => {
		const { db, ctrs } = await setUp();
		ctrs.answer('list', 'down');

		const data = await runRecords(db);
		expect(data.records).toEqual([]);
		expect(data.vatusaReadable).toBe(false);
		expect(data.lead).toBeNull();
		expect(data.request.key).toBe('TRK-1');
		// The request's page still has its timeline, without the lines VATUSA's records give.
		const page = await run(db);
		expect(page.request.key).toBe('TRK-1');
		expect(page.timeline.at(-1)).toMatchObject({ key: 'complete' });
	});

	it('gives the request’s page no records: they are its records page’s', async () => {
		const { db } = await setUp();
		const data = await run(db);

		expect(data).not.toHaveProperty('records');
		expect(data).not.toHaveProperty('lead');
	});

	it('is a 404 on the records page for a key that isn’t this controller’s, and to anyone who may not open the request', async () => {
		const { db } = await setUp();

		expect((await refusal(runRecords(db, { cid: '1999999' }))).status).toBe(404);
		expect((await refusal(runRecords(db, { roles: [] }))).status).toBe(404);
	});

	it('still lists the gradesheets when VATUSA is down, not saying whether VATUSA holds them', async () => {
		const { db, ctrs } = await setUp();
		await seedGradesheet(db, { startedAt: new Date('2026-10-05T15:00:00Z') });
		await seedGradesheet(db, {
			id: 'sheet-2',
			vatusaRecordId: 71,
			startedAt: new Date('2026-10-06T15:00:00Z')
		});
		ctrs.answer('list', 'down');

		const data = await runRecords(db);
		expect(data.vatusaReadable).toBe(false);
		expect(
			data.records.map((record: any) => [record.key, record.score, record.lesson.filed])
		).toEqual([
			['gradesheet:sheet-2', null, null],
			['gradesheet:sheet-1', null, null]
		]);
	});

	it('loads without the card, and so no form, when Jira is down', async () => {
		const { db, trk } = await setUp();
		trk.fail(() => true, 500, 'Internal error');

		const data = await run(db);
		expect(data.card).toBeNull();
		expect(data.stages).toEqual([]);
		expect(data.jiraError).toMatch(/^Couldn't read TRK-1 from Jira: /);
		expect(data.request.key).toBe('TRK-1');
	});

	it('offers no actions on a closed request, and no availability or contact', async () => {
		const { db } = await setUp({ status: 'completed' });
		const data = await run(db);

		expect(data.row).toBeNull();
		expect(data.request).toMatchObject({ closed: true, availability: null, contact: null });
	});

	it('gives the request’s timeline at Completed, the rating exam not passed on its day', async () => {
		const { db } = await setUp({
			status: 'completed',
			reFailedOn: '2026-10-10',
			statusSince: new Date('2026-10-18T12:00:00Z')
		});
		const { timeline } = await run(db);

		const keys = timeline.map(
			(step: { key: string; state: string }) => `${step.key}:${step.state}`
		);
		expect(keys.slice(-4)).toEqual([
			'exam-failed:unmet',
			'catp:done',
			'exam:done',
			'complete:done'
		]);
		expect(timeline.find((step: { key: string }) => step.key === 'exam-failed')).toMatchObject({
			label: 'Rating exam not passed',
			date: '2026-10-10'
		});
		expect(timeline.at(-1)).toMatchObject({ label: 'Course complete', date: '2026-10-18' });
	});

	it('has no failed exam in the timeline of a request with no fail date', async () => {
		const { db } = await setUp({ status: 'completed' });
		const { timeline } = await run(db);

		expect(timeline.map((step: { key: string }) => step.key)).not.toContain('exam-failed');
		expect(timeline.at(-1)).toMatchObject({ key: 'complete', state: 'done' });
	});

	it('offers no actions at Audit', async () => {
		const { db } = await setUp({ status: 'certification-update' });
		const data = await run(db);

		expect(data.row).toBeNull();
		expect(data.request.closed).toBe(false);
	});

	it("is a 404 for a key that isn't this controller's request", async () => {
		const { db } = await setUp();

		const thrown = await refusal(run(db, { cid: '1000999' }));
		expect(thrown.status).toBe(404);
		expect(thrown.body?.message).toBe('No enrollment in the app for TRK-1.');
	});

	it('is a 404 for a key no request has', async () => {
		const { db } = await setUp();

		const thrown = await refusal(run(db, { key: 'TRK-404' }));
		expect(thrown.status).toBe(404);
		expect(thrown.body?.message).toBe('No enrollment in the app for TRK-404.');
	});

	it('gives training:students:manage the request, its card and its actions, but not Enrollment details', async () => {
		const { db } = await setUp();
		const data = await run(db, { roles: ['training:students:manage'] });

		expect(data.viewer).toBe('staff');
		expect(data.offer).toBeNull();
		expect(data.card.reAttempts).toBe(2);
		expect(data.jiraUrl).toBe('https://jira.test/browse/TRK-1');
		expect(data.row).toMatchObject({ id: 'req-1', status: 'in-training' });
		expect(data.request.contact).toBe('Discord message');
		expect(data.removalReasons.map((reason: { name: string }) => reason.name)).toEqual([
			'no-response',
			'not-eligible',
			'duplicate',
			'other'
		]);
	});

	it('offers training:students:manage no actions on a closed request, or at Audit', async () => {
		for (const status of ['withdrawn', 'certification-update'] as const) {
			const { db } = await setUp({ status });
			expect((await run(db, { roles: ['training:students:manage'] })).row).toBeNull();
		}
	});

	it('shows other facilities’ records on the request’s positions to a training admin only', async () => {
		const { db } = await setUp();

		const admin = await runRecords(db);
		expect(admin.records.map((record: any) => record.id)).toEqual([74, 71]);

		const staff = await runRecords(db, { roles: ['training:students:manage'] });
		expect(staff.records.map((record: any) => record.id)).toEqual([71]);
	});

	describe('Who taught them', () => {
		// Made up: three hours by the seeded teacher, one by a teacher at another facility.
		const TAUGHT = {
			[STUDENT.cid]: [
				{ id: 81, instructor_id: Number(TEACHER.cid), position: 'XXX_GND', duration: '03:00:00' },
				{
					id: 82,
					instructor_id: 1000777,
					position: 'YYY_DEL',
					facility_id: 'ZXX',
					duration: '01:00:00'
				},
				{ id: 83, instructor_id: 1000777, position: 'XXX_TWR', duration: '05:00:00' }
			]
		};

		it('gives a training admin each teacher’s time and share by the 40% rule, read from VATUSA', async () => {
			const { db } = await setUp({}, TAUGHT);
			const data = await run(db);

			expect(data.taught).toEqual({
				from: 'live',
				readAt: null,
				teachers: [
					{ cid: TEACHER.cid, name: 'Sam Teacher', seconds: 3 * 3600, share: '75%' },
					{ cid: '1000777', name: '1000777', seconds: 3600, share: '25%' }
				]
			});
		});

		it('falls back to the shares last saved while VATUSA can’t be read, saying when they were read', async () => {
			const { db, ctrs } = await setUp({}, TAUGHT);
			ctrs.answer('list', 'down');
			const readAt = new Date('2026-10-18T12:00:00Z');
			await saveShares(
				db,
				{ id: 'req-1' },
				{
					known: true,
					totalSeconds: 7200,
					byTeacher: new Map([[TEACHER.cid, 7200]])
				},
				readAt
			);

			expect((await run(db)).taught).toEqual({
				from: 'saved',
				readAt,
				teachers: [{ cid: TEACHER.cid, name: 'Sam Teacher', seconds: 7200, share: '100%' }]
			});
		});

		it('is null when it can’t be told, and for staff who aren’t training admins', async () => {
			const { db } = await setUp();
			expect((await run(db)).taught).toBeNull();

			const taught = await setUp({}, TAUGHT);
			expect((await run(taught.db, { roles: ['training:students:manage'] })).taught).toBeNull();
		});
	});

	it('is a 404 to anyone but staff who manage students or a teacher who may open it', async () => {
		const { db } = await setUp();

		for (const roles of [['training:certifications:edit'], []]) {
			const thrown = await refusal(run(db, { roles }));
			expect(thrown.status).toBe(404);
			expect(thrown.body?.message).toBe('No enrollment in the app for TRK-1.');
		}
	});
});

describe('/students/[cid]/enrollments/[key]: a teacher sharing the request teacher’s initials', () => {
	it('opens it as a cover, not as its teacher, when the request holds the other’s CID', async () => {
		const db = testDb();
		const { users } = await seedSharedPair(db, {
			teacherCid: NEWER_TEACHER.cid,
			editionId: 'x-gc-v1'
		});
		vi.stubGlobal(
			'fetch',
			identityBeside(routeFetch(fakeBoard({ 'TRK-1': { status: 'In Training' } })), { users }).fetch
		);

		const data = (await load({
			locals: { db, session: testSession({ cid: TEACHER.cid }, []) },
			params: { cid: STUDENT.cid, key: 'TRK-1' },
			platform: { env: ENV }
		} as unknown as Parameters<typeof load>[0])) as any;

		expect(data.viewer).toBe('teacher');
		expect(data.offer).toMatchObject({
			teach: true,
			report: true,
			changeNext: false,
			completeTraining: null,
			result: false,
			release: false
		});
		expect(data.mayEditAvailability).toBe(false);
		expect(data.request).toMatchObject({ teacher: 'Nia Newer' });
	});
});

describe('/admin/cards/[issueKey]', () => {
	async function redirectRun(db: ReturnType<typeof testDb>, issueKey: string, roles = ADMIN) {
		return redirectLoad({
			locals: { db, session: testSession({ cid: VIEWER }, roles) },
			params: { issueKey }
		} as unknown as Parameters<typeof redirectLoad>[0]);
	}

	it("redirects to the request's page with a 308", async () => {
		const { db } = await setUp();

		const thrown = await refusal(redirectRun(db, 'TRK-1'));
		expect(thrown.status).toBe(308);
		expect(thrown.location).toBe(`/students/${STUDENT.cid}/enrollments/TRK-1`);
	});

	it('is a 404 for a key no request has', async () => {
		const { db } = await setUp();

		const thrown = await refusal(redirectRun(db, 'TRK-404'));
		expect(thrown.status).toBe(404);
		expect(thrown.body?.message).toBe('No enrollment in the app for TRK-404.');
	});

	it('turns away anyone but a training admin, without naming the CID', async () => {
		const { db } = await setUp();

		for (const roles of [['training:certifications:edit'], ['training:students:manage'], []]) {
			const thrown = await refusal(redirectRun(db, 'TRK-1', roles));
			expect(thrown.status).toBe(303);
			expect(thrown.location).toBe('/');
		}
	});
});

describeNamedActions('/students/[cid]/enrollments/[key]', actions, [
	'assignVatusa',
	'completeVatusa',
	'assignTeacher',
	'changeTeacher',
	'changeNextLesson',
	'place',
	'allowExaminer',
	'discardLesson',
	'changeCourse',
	'removeStudent',
	'withdrawStudent',
	'keepInLine',
	'stopKeepingInLine',
	'edit',
	'editAvailabilityAndContact',
	'completeTraining',
	'changeNext',
	'claimExam',
	'releaseExam',
	'completeExam',
	'failExam'
]);

describe('/students/[cid]/enrollments/[key]: who is offered Release this exam', () => {
	/** The request at Rating Exam, claimed by `examiner`, with an active teacher whose initials are EX. */
	async function atExam(examiner: string | null) {
		const set = await setUp({ status: 'rating-exam', reInstructor: examiner });
		await seedStudent(set.db, {
			member: null,
			request: null,
			teacher: { cid: VIEWER, initials: 'EX' },
			teacherMember: { firstName: 'Eve', lastName: 'Examiner' }
		});
		const trk = fakeBoard({ 'TRK-1': { status: 'Rating Exam' } });
		const users = usersWithInitials({ [TEACHER.cid]: TEACHER.initials, [VIEWER]: 'EX' });
		vi.stubGlobal('fetch', identityBeside(routeFetch(trk, set.ctrs), { users }).fetch);
		return set.db;
	}

	it('offers it to a training admin on a claimed exam, in their menu', async () => {
		const db = await atExam('OT');
		expect((await run(db)).release).toBe(true);
	});

	it('offers it to staff who are the examiner on the card, and not to other staff', async () => {
		const staff = { roles: ['training:students:manage'] };
		expect((await run(await atExam('EX'), staff)).release).toBe(true);
		expect((await run(await atExam('OT'), staff)).release).toBe(false);
	});

	it('offers it to nobody on an exam nobody has claimed', async () => {
		expect((await run(await atExam(null))).release).toBe(false);
	});
});
