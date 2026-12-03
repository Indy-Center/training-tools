import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database } from '$lib/server/db';
import { JIRA_FIELDS } from '$lib/server/jira/fields';
import { testDb } from '$lib/server/test-db';
import { routeFetch } from '$lib/testing/fetch';
import {
	cookieJar,
	IDENTITY_ENV,
	identityBeside,
	testSession,
	usersWithInitials
} from '$lib/testing/identity';
import { CMS_ENV, fakeCms } from '$lib/testing/cms';
import { fakeBoard, JIRA_ENV } from '$lib/testing/jira';
import { describeNamedActions } from '$lib/testing/named-actions';
import { seedStudent, STUDENT, TEACHER } from '$lib/testing/seed';
import { fakeVatusaRecords } from '$lib/testing/vatusa';
import { actions, load } from './+page.server';

describeNamedActions('/teach/report/[id]', actions, ['submit']);

let db: Database;

/** The report as typed: a training session, no tick. */
const REPORT = {
	start: '2026-11-21T18:00:00.000Z',
	duration: '1:30',
	position: 'xxx_gnd',
	location: '1',
	score: '3',
	lesson: 's-gc-4',
	notes: 'Taxi routes and readbacks.'
};

const VALUES = {
	start: '2026-11-21T18:00:00.000Z',
	duration: '1:30',
	position: 'XXX_GND',
	location: '1',
	otsStatus: '',
	finish: '',
	score: '3',
	lesson: 'S-GC-4',
	notes: 'Taxi routes and readbacks.'
};

beforeEach(() => {
	db = testDb();
	vi.spyOn(console, 'error').mockImplementation(() => {});
	vi.spyOn(console, 'log').mockImplementation(() => {});
	vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

/** The student and their teacher, TRK and VATUSA beside identity, in `CTRS_SUBMIT` mode. */
async function setUp(
	mode: 'live' | 'test',
	transitions = [{ id: '1', name: 'To Rating Exam', to: { id: '1', name: 'Rating Exam' } }]
) {
	const { users } = await seedStudent(db);
	const trk = fakeBoard({ 'TRK-1': { status: 'In Training' } }, { transitions });
	const ctrs = fakeVatusaRecords({}, { nextId: 7101 });
	vi.stubGlobal('fetch', identityBeside(routeFetch(trk, ctrs), { users }).fetch);
	const env = {
		...JIRA_ENV,
		...IDENTITY_ENV,
		VATUSA_API_KEY: 'made-up-key',
		CTRS_SUBMIT: mode
	} as unknown as Partial<Env>;
	return { trk, ctrs, env };
}

const TOAST_COOKIE = 'centerline-toasts';

/** The cookies of the last `submit`, for the toast it raised. */
let jar: ReturnType<typeof cookieJar>;

/** The toasts the last `submit` raised, as `<Toaster>` reads them from the cookie. */
function toasts() {
	const last = jar.set.filter((cookie) => cookie.name === TOAST_COOKIE).at(-1);
	return last ? JSON.parse(last.value) : [];
}

async function submit(env: Partial<Env>, fields: Record<string, string> = REPORT) {
	const body = new FormData();
	for (const [name, value] of Object.entries(fields)) body.set(name, value);
	jar = cookieJar();
	return actions.submit({
		cookies: jar.cookies,
		locals: { db, session: testSession({ cid: TEACHER.cid, name: 'Sam Teacher' }) },
		params: { id: 'req-1' },
		request: new Request('https://training.test/teach/report/req-1?/submit', {
			method: 'POST',
			body
		}),
		platform: { env }
	} as unknown as Parameters<typeof actions.submit>[0]);
}

describe('/teach/report/[id] ?/submit', () => {
	it('files the report in the teacher’s name and goes back to /teach, saying so with its id', async () => {
		const { ctrs, env } = await setUp('live');

		const answer = await submit(env).catch((thrown: unknown) => thrown);

		expect(answer).toMatchObject({ status: 303, location: '/teach' });
		expect(toasts()).toEqual([
			expect.objectContaining({
				level: 'success',
				message: 'Training report filed with VATUSA (record 7101).'
			})
		]);
		expect(ctrs.sent('file')).toEqual([
			expect.objectContaining({
				cid: STUDENT.cid,
				test: false,
				saved: true,
				form: {
					instructor_id: TEACHER.cid,
					session_date: '2026-11-21 18:00',
					position: 'XXX_GND',
					duration: '01:30',
					location: '1',
					ots_status: '0',
					score: '3',
					notes: '<p>[S-GC-4] Taxi routes and readbacks.</p>'
				}
			})
		]);
	});

	it('files a Recommend, then moves the card', async () => {
		const { trk, env } = await setUp('live');

		const answer = await submit(env, { ...REPORT, finish: 'rating-exam' }).catch(
			(thrown: unknown) => thrown
		);

		expect(answer).toMatchObject({ status: 303, location: '/teach' });
		expect(trk.moves()).toEqual([{ issue: 'TRK-1', id: '1', to: 'Rating Exam' }]);
		expect(toasts()).toEqual([
			expect.objectContaining({
				level: 'success',
				message:
					"Training report filed with VATUSA (record 7101), and the student's enrollment was updated."
			})
		]);
	});

	it('keeps card=stuck when the report is filed but the card cannot move', async () => {
		// A board with no way out of In Training.
		const { env } = await setUp('live', []);

		const answer = await submit(env, { ...REPORT, finish: 'rating-exam' }).catch(
			(thrown: unknown) => thrown
		);

		expect(answer).toMatchObject({ status: 303, location: '/teach?card=stuck' });
		expect(toasts()).toEqual([
			expect.objectContaining({ message: 'Training report filed with VATUSA (record 7101).' })
		]);
	});

	it('answers each problem with its field, and sends nothing', async () => {
		const { ctrs, env } = await setUp('live');

		const answer = await submit(env, { ...REPORT, start: 'not a date', lesson: '' });

		expect(answer).toMatchObject({
			status: 400,
			data: {
				values: { ...VALUES, start: 'not a date', lesson: '' },
				problems: [
					{ field: 'start', message: 'Give the date and time it started.' },
					{ field: 'lesson', message: 'Give the lesson number, like A-GC-2.' }
				]
			}
		});
		expect(ctrs.sent('file')).toEqual([]);
	});

	it('refuses the whole report with no API key set', async () => {
		const { env } = await setUp('live');

		const answer = await submit({ ...env, VATUSA_API_KEY: undefined });

		expect(answer).toMatchObject({
			status: 503,
			data: {
				values: VALUES,
				errors: ['No VATUSA API key is set, so the report cannot be filed from here.']
			}
		});
	});

	it('shows VATUSA’s refusal, keeping the form and moving no card', async () => {
		const { ctrs, trk, env } = await setUp('live');
		ctrs.answer('file', { refuse: 'Instructor not found', status: 400 });

		const answer = await submit(env, { ...REPORT, finish: 'rating-exam' });

		expect(answer).toMatchObject({
			status: 502,
			data: {
				values: { ...VALUES, finish: 'rating-exam' },
				errors: ['VATUSA refused the report: Instructor not found']
			}
		});
		expect(trk.moves()).toEqual([]);
	});

	it('shows the message from an error in a 200 as a refusal', async () => {
		const { ctrs, env } = await setUp('live');
		ctrs.answer('file', { error: 'Invalid duration' });

		const answer = await submit(env);

		expect(answer).toMatchObject({
			status: 502,
			data: { values: VALUES, errors: ['VATUSA refused the report: Invalid duration'] }
		});
	});

	it('says to check VATUSA’s records when it answered OK with no id', async () => {
		const { ctrs, trk, env } = await setUp('live');
		ctrs.answer('file', 'no-id');

		const answer = await submit(env, { ...REPORT, finish: 'rating-exam' });

		expect(answer).toMatchObject({
			status: 502,
			data: {
				values: { ...VALUES, finish: 'rating-exam' },
				errors: ["VATUSA didn't say it kept the report. Check its records before sending it again."]
			}
		});
		expect(trk.moves()).toEqual([]);
	});

	it('keeps the form on a network failure, saying VATUSA may have it, and moves no card', async () => {
		const { ctrs, trk, env } = await setUp('live');
		ctrs.answer('file', 'down');

		const answer = await submit(env, { ...REPORT, finish: 'rating-exam' });

		expect(answer).toMatchObject({
			status: 502,
			data: {
				values: { ...VALUES, finish: 'rating-exam' },
				errors: ['VATUSA may have this report. Check its records before sending it again.']
			}
		});
		expect(trk.moves()).toEqual([]);
	});

	it('treats ten seconds without an answer as a network failure', async () => {
		const { ctrs, trk, env } = await setUp('live');
		ctrs.answer('file', 'hang');
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

		const submitting = submit(env, { ...REPORT, finish: 'rating-exam' });
		await vi.advanceTimersByTimeAsync(10_000);

		expect(await submitting).toMatchObject({
			status: 502,
			data: {
				errors: ['VATUSA may have this report. Check its records before sending it again.']
			}
		});
		expect(trk.moves()).toEqual([]);
	});

	it('in test mode has VATUSA check it, keeps the form, and moves no card', async () => {
		const { ctrs, trk, env } = await setUp('test');

		const answer = await submit(env, { ...REPORT, finish: 'rating-exam' });

		expect(answer).toEqual({ values: { ...VALUES, finish: 'rating-exam' }, tested: true });
		expect(ctrs.sent('file')).toEqual([expect.objectContaining({ test: true, saved: false })]);
		expect(ctrs.records(STUDENT.cid)).toEqual([]);
		expect(trk.moves()).toEqual([]);
	});
});

describe('/teach/report/[id] ?/submit dates the card with the session’s facility day', () => {
	it('dates Training Completed the day before for a session at 02:30 Zulu', async () => {
		const { trk, env } = await setUp('live');

		const answer = await submit(env, {
			...REPORT,
			start: '2026-11-22T02:30:00.000Z',
			finish: 'rating-exam'
		}).catch((thrown: unknown) => thrown);

		expect(answer).toMatchObject({ status: 303, location: '/teach' });
		expect(trk.writes('TRK-1')[0]).toEqual({ [JIRA_FIELDS.trainingCompleted]: '2026-11-21' });
		expect(trk.card('TRK-1')!.fields[JIRA_FIELDS.trainingCompleted]).toBe('2026-11-21');
	});

	/** The reporting teacher examines: the card is at Rating Exam, taught by someone else. */
	async function setUpExam(
		transitions = [
			{ id: '2', name: 'To Audit', to: { id: '2', name: 'Audit' } },
			{ id: '3', name: 'To Needs CATP', to: { id: '3', name: 'Needs CATP' } }
		]
	) {
		const { users } = await seedStudent(db, {
			request: { status: 'rating-exam', teacher: 'OT', reInstructor: TEACHER.initials }
		});
		const trk = fakeBoard(
			{
				'TRK-1': {
					status: 'Rating Exam',
					fields: { [JIRA_FIELDS.trainingCompleted]: '2026-11-10' }
				}
			},
			{ transitions }
		);
		const ctrs = fakeVatusaRecords({}, { nextId: 7101 });
		vi.stubGlobal('fetch', identityBeside(routeFetch(trk, ctrs), { users }).fetch);
		const env = {
			...JIRA_ENV,
			...IDENTITY_ENV,
			VATUSA_API_KEY: 'made-up-key',
			CTRS_SUBMIT: 'live'
		} as unknown as Partial<Env>;
		return { trk, env };
	}

	const LATE_EXAM = { ...REPORT, start: '2026-11-22T02:30:00.000Z' };

	it('dates RE Completed with the session’s day on a pass', async () => {
		const { trk, env } = await setUpExam();

		const answer = await submit(env, { ...LATE_EXAM, otsStatus: '1' }).catch(
			(thrown: unknown) => thrown
		);

		expect(answer).toMatchObject({ status: 303, location: `/teach?evaluate=${STUDENT.cid}` });
		expect(trk.writes('TRK-1')[0]).toEqual({ [JIRA_FIELDS.reCompleted]: '2026-11-21' });
		expect(trk.moves()).toEqual([{ issue: 'TRK-1', id: '2', to: 'Audit' }]);
	});

	it('writes RE Failed with the session’s day before the move on a fail', async () => {
		const { trk, env } = await setUpExam();

		const answer = await submit(env, { ...LATE_EXAM, otsStatus: '2' }).catch(
			(thrown: unknown) => thrown
		);

		expect(answer).toMatchObject({ status: 303, location: `/teach?evaluate=${STUDENT.cid}` });
		expect(trk.writes('TRK-1')[0]).toEqual({ [JIRA_FIELDS.reFailed]: '2026-11-21' });
		expect(trk.moves()).toEqual([{ issue: 'TRK-1', id: '3', to: 'Needs CATP' }]);
		expect(trk.card('TRK-1')!.fields[JIRA_FIELDS.reFailed]).toBe('2026-11-21');
	});

	it('keeps card=stuck beside the evaluation form when an exam result cannot move the card', async () => {
		const { env } = await setUpExam([]);

		const answer = await submit(env, { ...LATE_EXAM, otsStatus: '1' }).catch(
			(thrown: unknown) => thrown
		);

		expect(answer).toMatchObject({
			status: 303,
			location: `/teach?card=stuck&evaluate=${STUDENT.cid}`
		});
		expect(toasts()).toEqual([
			expect.objectContaining({ message: 'Training report filed with VATUSA (record 7101).' })
		]);
	});
});

describe('/teach/report/[id] for a gradesheet student', () => {
	/** The student on gradesheets (edition x-gc-v1: X-GC-1, X-GC-2, then the exam), with TRK, VATUSA and the CMS. */
	async function setUpGradesheets(request: Record<string, unknown>, teacherCid = TEACHER.cid) {
		const { users } = await seedStudent(db, {
			request: { editionId: 'x-gc-v1', editionNumber: 1, ...request }
		});
		if (teacherCid !== TEACHER.cid) {
			await seedStudent(db, {
				member: null,
				request: null,
				teacher: { cid: teacherCid, initials: 'OT' },
				teacherMember: { cid: teacherCid, firstName: 'Ola', lastName: 'Cover' }
			});
			Object.assign(users, usersWithInitials({ [teacherCid]: 'OT' }));
		}
		const trk = fakeBoard(
			{ 'TRK-1': { status: 'In Training' } },
			{ transitions: [{ id: '1', name: 'To Rating Exam', to: { id: '1', name: 'Rating Exam' } }] }
		);
		const ctrs = fakeVatusaRecords({}, { nextId: 7101 });
		const cms = fakeCms();
		vi.stubGlobal('fetch', identityBeside(routeFetch(trk, ctrs, cms), { users }).fetch);
		const env = {
			...JIRA_ENV,
			...IDENTITY_ENV,
			...CMS_ENV,
			VATUSA_API_KEY: 'made-up-key',
			CTRS_SUBMIT: 'live'
		} as unknown as Partial<Env>;
		return { trk, ctrs, cms, env };
	}

	const loaded = async (env: Partial<Env>, cid = TEACHER.cid) =>
		(await load({
			locals: { db, session: testSession({ cid, name: 'Sam Teacher' }) },
			params: { id: 'req-1' },
			platform: { env }
		} as unknown as Parameters<typeof load>[0])) as { finishChoices: string[] };

	const STILL_ONE = { lessonPasses: { 'plan-x-gc-1': 'sheet-1' } };
	const ALL_PASSED = { lessonPasses: { 'plan-x-gc-1': 'sheet-1', 'plan-x-gc-2': 'sheet-2' } };

	it('hides the tick while a lesson plan is still to pass', async () => {
		const { env } = await setUpGradesheets(STILL_ONE);

		expect((await loaded(env)).finishChoices).toEqual([]);
	});

	it('offers the tick once every lesson plan is passed', async () => {
		const { env } = await setUpGradesheets(ALL_PASSED);

		expect((await loaded(env)).finishChoices).toEqual(['rating-exam']);
	});

	it('refuses a Recommend while a lesson plan is still to pass, filing nothing and moving nothing', async () => {
		const { trk, ctrs, env } = await setUpGradesheets(STILL_ONE);

		const answer = await submit(env, { ...REPORT, finish: 'rating-exam' });

		expect(answer).toMatchObject({
			status: 400,
			data: { values: { ...VALUES, finish: 'rating-exam' }, errors: ['Still to pass: X-GC-2.'] }
		});
		expect(ctrs.sent('file')).toEqual([]);
		expect(trk.moves()).toEqual([]);
	});

	it('files a report without the tick as before', async () => {
		const { trk, ctrs, env } = await setUpGradesheets(STILL_ONE);

		const answer = await submit(env).catch((thrown: unknown) => thrown);

		expect(answer).toMatchObject({ status: 303, location: '/teach' });
		expect(ctrs.sent('file')).toHaveLength(1);
		expect(trk.moves()).toEqual([]);
	});

	it('files a Recommend and moves the card once every lesson plan is passed', async () => {
		const { trk, ctrs, env } = await setUpGradesheets(ALL_PASSED);

		const answer = await submit(env, { ...REPORT, finish: 'rating-exam' }).catch(
			(thrown: unknown) => thrown
		);

		expect(answer).toMatchObject({ status: 303, location: '/teach' });
		expect(ctrs.sent('file')).toHaveLength(1);
		expect(trk.moves()).toEqual([{ issue: 'TRK-1', id: '1', to: 'Rating Exam' }]);
	});

	it('refuses a cover as not theirs, before what is still to pass', async () => {
		const { trk, ctrs, cms, env } = await setUpGradesheets(STILL_ONE, '1000002');
		jar = cookieJar();
		const form = new FormData();
		for (const [name, value] of Object.entries({ ...REPORT, finish: 'rating-exam' })) {
			form.set(name, value);
		}

		const answer = await Promise.resolve(
			actions.submit({
				cookies: jar.cookies,
				locals: { db, session: testSession({ cid: '1000002', name: 'Ola Cover' }) },
				params: { id: 'req-1' },
				request: new Request('https://training.test/teach/report/req-1?/submit', {
					method: 'POST',
					body: form
				}),
				platform: { env }
			} as unknown as Parameters<typeof actions.submit>[0])
		).catch((thrown: unknown) => thrown);

		expect(answer).toMatchObject({
			status: 404,
			body: { message: 'That student is not yours to report on, or their request has closed.' }
		});
		expect(ctrs.sent('file')).toEqual([]);
		expect(trk.moves()).toEqual([]);
		expect(cms.calls.filter((call) => call.read === 'edition')).toEqual([]);
	});
});
