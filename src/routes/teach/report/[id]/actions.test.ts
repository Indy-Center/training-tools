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
import { fakeLarry } from '$lib/testing/larry';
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
			qualification: { level: 'evaluator' },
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

	it('refuses a cover’s Recommend as not theirs, before what is still to pass', async () => {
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
			status: 400,
			data: {
				problems: [
					{
						field: null,
						message: 'That is not yours to do, or it has already been done. Reload the page.'
					}
				]
			}
		});
		expect(ctrs.sent('file')).toEqual([]);
		expect(trk.moves()).toEqual([]);
		expect(cms.calls.filter((call) => call.read === 'edition')).toEqual([]);
	});
});

describe('/teach/report/[id] a teacher covering', () => {
	const COVER = { cid: '1000002', initials: 'OT', name: 'Ola Cover' };

	/**
	 * The student is Sam Teacher's (`ST`); Ola Cover (`OT`) is qualified on the course too.
	 * `larry` is what the message to the assigned teacher goes through.
	 */
	async function setUpCover(
		mode: 'live' | 'test' = 'live',
		options: { request?: Record<string, unknown>; qualified?: boolean } = {}
	) {
		const { users } = await seedStudent(db, { request: options.request });
		await seedStudent(db, {
			member: null,
			request: null,
			teacher: { cid: COVER.cid, initials: COVER.initials },
			teacherMember: { cid: COVER.cid, firstName: 'Ola', lastName: 'Cover' },
			qualification: options.qualified === false ? null : {}
		});
		Object.assign(users, usersWithInitials({ [COVER.cid]: COVER.initials }));
		const trk = fakeBoard({ 'TRK-1': { status: 'In Training' } });
		const ctrs = fakeVatusaRecords({}, { nextId: 7101 });
		vi.stubGlobal('fetch', identityBeside(routeFetch(trk, ctrs), { users }).fetch);
		const larry = fakeLarry();
		const env = {
			...JIRA_ENV,
			...IDENTITY_ENV,
			VATUSA_API_KEY: 'made-up-key',
			CTRS_SUBMIT: mode,
			LARRY: larry.binding
		} as unknown as Partial<Env>;
		return { trk, ctrs, larry, env };
	}

	async function submitAs(env: Partial<Env>, fields: Record<string, string> = REPORT) {
		const body = new FormData();
		for (const [name, value] of Object.entries(fields)) body.set(name, value);
		jar = cookieJar();
		return Promise.resolve(
			actions.submit({
				cookies: jar.cookies,
				locals: { db, session: testSession({ cid: COVER.cid, name: COVER.name }) },
				params: { id: 'req-1' },
				request: new Request('https://training.test/teach/report/req-1?/submit', {
					method: 'POST',
					body
				}),
				platform: { env }
			} as unknown as Parameters<typeof actions.submit>[0])
		).catch((thrown: unknown) => thrown);
	}

	it('files a report in their own name and tells the assigned teacher who, when, where and the records', async () => {
		const { ctrs, larry, env } = await setUpCover();

		const answer = await submitAs(env);

		expect(answer).toMatchObject({ status: 303, location: '/teach' });
		expect(ctrs.sent('file')).toEqual([
			expect.objectContaining({
				cid: STUDENT.cid,
				form: expect.objectContaining({ instructor_id: COVER.cid })
			})
		]);
		expect(larry.direct).toHaveLength(1);
		expect(larry.direct[0]).toMatchObject({ cid: TEACHER.cid, allowedMentions: { parse: [] } });
		const [embed] = larry.direct[0].embeds ?? [];
		expect(embed).toMatchObject({
			title: 'Ola Cover filed a training report on Jo Rivera',
			url: `https://www.vatusa.net/legacy/mgt/controller/${STUDENT.cid}`
		});
		expect((embed.fields ?? []).map((field) => [field.name, field.value])).toEqual([
			[
				'Student',
				`[Jo Rivera](https://training.flyindycenter.com/students/${STUDENT.cid}/enrollments/TRK-1) (${STUDENT.cid})`
			],
			['Teacher', 'Ola Cover'],
			['When', '2026-11-21 18:00 Zulu'],
			['Position', 'XXX_GND']
		]);
	});

	it('tells nobody in test mode, where nothing was filed', async () => {
		const { larry, env } = await setUpCover('test');

		const answer = await submitAs(env);

		expect(answer).toMatchObject({ tested: true });
		expect(larry.direct).toEqual([]);
	});

	it('tells nobody when VATUSA refuses the report', async () => {
		const { ctrs, larry, env } = await setUpCover();
		ctrs.answer('file', { refuse: 'Instructor not found', status: 400 });

		expect(await submitAs(env)).toMatchObject({ status: 502 });
		expect(larry.direct).toEqual([]);
	});

	it('tells nobody when the student has no assigned teacher', async () => {
		const { larry, env } = await setUpCover('live', { request: { teacher: null } });

		expect(await submitAs(env)).toMatchObject({ status: 303, location: '/teach' });
		expect(larry.direct).toEqual([]);
	});

	it('still files the report when the message is refused', async () => {
		const { ctrs, larry, env } = await setUpCover();
		larry.refuse('enqueueDirect');

		expect(await submitAs(env)).toMatchObject({ status: 303, location: '/teach' });
		expect(ctrs.sent('file')).toHaveLength(1);
	});

	it('is refused a finish, filing nothing and telling nobody', async () => {
		const { trk, ctrs, larry, env } = await setUpCover();

		const answer = await submitAs(env, { ...REPORT, finish: 'rating-exam' });

		expect(answer).toMatchObject({
			status: 400,
			data: {
				problems: [
					{
						field: null,
						message: 'That is not yours to do, or it has already been done. Reload the page.'
					}
				]
			}
		});
		expect(ctrs.sent('file')).toEqual([]);
		expect(trk.moves()).toEqual([]);
		expect(larry.direct).toEqual([]);
	});

	it('is refused an exam result, filing nothing and telling nobody', async () => {
		const { ctrs, larry, env } = await setUpCover('live', { request: { status: 'rating-exam' } });

		const answer = await submitAs(env, { ...REPORT, otsStatus: '1' });

		expect(answer).toMatchObject({
			status: 400,
			data: {
				problems: [
					{ field: null, message: "Only the student's examiner can report a rating exam result." }
				]
			}
		});
		expect(ctrs.sent('file')).toEqual([]);
		expect(larry.direct).toEqual([]);
	});

	it('is refused without a qualification on the course', async () => {
		const { ctrs, env } = await setUpCover('live', { qualified: false });

		expect(await submitAs(env)).toMatchObject({
			status: 404,
			body: { message: 'That student is not yours to report on, or their request has closed.' }
		});
		expect(ctrs.sent('file')).toEqual([]);
	});

	it('does not tell the assigned teacher of their own report', async () => {
		const { larry, env } = await setUpCover();

		expect(await submit(env).catch((thrown: unknown) => thrown)).toMatchObject({
			status: 303,
			location: '/teach'
		});
		expect(larry.direct).toEqual([]);
	});
});
