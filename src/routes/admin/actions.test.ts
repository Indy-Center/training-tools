import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { cookieJar, testSession } from '$lib/testing/identity';
import { JIRA_BASE_URL, JIRA_ENV } from '$lib/testing/jira';
import { routeFetch } from '$lib/testing/fetch';
import { seedStudent } from '$lib/testing/seed';
import { describeNamedActions } from '$lib/testing/named-actions';
import { Role } from '$lib/utils/permissions';
import { testDb } from '$lib/server/test-db';
import type { Database } from '$lib/server/db';
import { enrollmentsTable } from '$lib/db/schema/enrollments';
import { syncStateTable } from '$lib/db/schema/sync-state';
import { activityLogTable } from '$lib/db/schema/activity-log';
import { actingAs } from '$lib/server/activity';
import { syncRoster } from '$lib/server/roster';
import { DROPDOWN_STATE_KEY } from '$lib/server/teachers/dropdowns';
import { fetchRoster } from '$lib/server/vatusa';
import type { VatusaRosterMember } from '$lib/types/vatusa';
import { actions, load } from './+page.server';

vi.mock('$lib/server/vatusa', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/server/vatusa')>()),
	fetchRoster: vi.fn()
}));

describeNamedActions('/admin', actions, ['retry', 'applyRosterHold']);

const TOAST_COOKIE = 'centerline-toasts';

/** The toasts an action raised, as `<Toaster>` reads them from the cookie. */
function toasts(jar: ReturnType<typeof cookieJar>) {
	const last = jar.set.filter((cookie) => cookie.name === TOAST_COOKIE).at(-1);
	return last ? JSON.parse(last.value) : [];
}

describe('/admin access', () => {
	const home = { status: 303, location: '/' };

	// Every other training role, held together, is still not admin.
	const notAdmin = {
		session: {
			user: { cid: '1234567' },
			roles: [Role.TEACHERS, Role.CERTIFICATIONS, Role.INSTRUCTOR, Role.STUDENTS]
		}
	};

	it('sends anyone but a training admin home, before reading anything', async () => {
		const event = { locals: notAdmin } as unknown as Parameters<typeof load>[0];
		await expect(async () => load(event)).rejects.toMatchObject(home);
	});

	// A form action runs before any load, so the load's check does not cover it.
	it('checks again in each action', async () => {
		const retry = { locals: notAdmin } as unknown as Parameters<typeof actions.retry>[0];
		await expect(async () => actions.retry(retry)).rejects.toMatchObject(home);
		const apply = { locals: notAdmin } as unknown as Parameters<typeof actions.applyRosterHold>[0];
		await expect(async () => actions.applyRosterHold(apply)).rejects.toMatchObject(home);
	});
});

const admin = {
	session: testSession({ cid: '9990001', name: 'Pat Admin' }, [Role.ADMIN])
};

describe('/admin requests not on the board', () => {
	const REQUESTED = new Date('2026-11-20T15:00:00Z');
	let db: Database;

	/** A request with no card yet, tried `attempts` times. */
	async function unfiled(attempts: number, overrides: { id?: string; cid?: string } = {}) {
		const id = overrides.id ?? 'req-1';
		const cid = overrides.cid ?? '1000100';
		await seedStudent(db, {
			member: { cid, firstName: 'Jo', lastName: 'Rivera' },
			request: {
				id,
				cid,
				jiraIssueKey: null,
				status: 'waitlist',
				teacher: null,
				jiraSyncAttempts: attempts,
				jiraSyncError: 'Field customfield_99999 is required.',
				createdAt: REQUESTED
			}
		});
	}

	function loadEvent() {
		return { locals: { ...admin, db } } as unknown as Parameters<typeof load>[0];
	}

	function retryEvent(id: string, jar = cookieJar()) {
		const data = new FormData();
		data.set('id', id);
		return {
			locals: { ...admin, db },
			request: { formData: async () => data },
			platform: { env: JIRA_ENV },
			cookies: jar.cookies
		} as unknown as Parameters<typeof actions.retry>[0];
	}

	/** TRK's create: files with `key`, or refuses with `refusal`. */
	function trkCreates(answer: { key: string } | { refusal: string }) {
		const created: unknown[] = [];
		vi.stubGlobal(
			'fetch',
			routeFetch({
				origin: JIRA_BASE_URL,
				fetch: async (input, init) => {
					const path = new URL(String(input)).pathname;
					if (init?.method !== 'POST' || path !== '/rest/api/3/issue') {
						return new Response(null, { status: 404 });
					}
					created.push(JSON.parse(String(init.body)));
					return 'key' in answer
						? Response.json({ id: '20001', key: answer.key })
						: Response.json({ errorMessages: [answer.refusal], errors: {} }, { status: 400 });
				}
			})
		);
		return created;
	}

	async function row(id: string) {
		return db.query.enrollmentsTable.findFirst({ where: eq(enrollmentsTable.id, id) });
	}

	beforeEach(() => {
		db = testDb();
		vi.spyOn(console, 'log').mockImplementation(() => {});
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		vi.spyOn(console, 'error').mockImplementation(() => {});
	});

	afterEach(() => {
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	it('returns nothing for either panel when there is no hold and nothing stuck', async () => {
		expect(await load(loadEvent())).toEqual({
			rosterHold: null,
			stuck: [],
			gradesheets: [],
			cardMoves: [],
			maxAttempts: 5,
			dropdowns: null
		});
	});

	describe('TRK dropdowns', () => {
		const CHECKED = new Date('2026-11-21T09:30:00Z');
		const none = { add: [], remove: [], rename: [] };

		async function store(drift: object) {
			await db
				.insert(syncStateTable)
				.values({ key: DROPDOWN_STATE_KEY, cursorAt: CHECKED, value: JSON.stringify(drift) });
		}

		it('returns the lines to change by hand, per dropdown, with when they were checked', async () => {
			await store({
				teacher: { add: ['AB'], remove: ['CD'], rename: [] },
				reInstructor: { add: [], remove: ['EF'], rename: [] }
			});
			const data = (await load(loadEvent())) as { dropdowns: unknown };
			expect(data.dropdowns).toEqual({
				lines: [
					'Teacher — Add: AB',
					'Teacher — Remove or disable: CD',
					'RE Instructor — Remove or disable: EF'
				],
				checkedAt: CHECKED
			});
		});

		it('returns nothing when the dropdowns match', async () => {
			await store({ teacher: none, reInstructor: none });
			expect(((await load(loadEvent())) as { dropdowns: unknown }).dropdowns).toBeNull();
		});

		it('returns nothing when they have never been checked', async () => {
			expect(((await load(loadEvent())) as { dropdowns: unknown }).dropdowns).toBeNull();
		});
	});

	it('returns a request the cron has stopped retrying, with its error', async () => {
		await unfiled(5);
		const data = (await load(loadEvent())) as { stuck: unknown[] };
		expect(data.stuck).toEqual([
			{
				id: 'req-1',
				cid: '1000100',
				name: 'Jo Rivera',
				course: 'S-GC',
				createdAt: REQUESTED,
				error: 'Field customfield_99999 is required.'
			}
		]);
	});

	it('leaves out a request still inside its tries', async () => {
		await unfiled(4);
		expect(await load(loadEvent())).toEqual({
			rosterHold: null,
			stuck: [],
			gradesheets: [],
			cardMoves: [],
			maxAttempts: 5,
			dropdowns: null
		});
	});

	it('files a stuck request and says so in a toast', async () => {
		await unfiled(5);
		const created = trkCreates({ key: 'TRK-901' });
		const jar = cookieJar();

		expect(await actions.retry(retryEvent('req-1', jar))).toBeUndefined();

		expect(created).toHaveLength(1);
		expect((await row('req-1'))?.jiraIssueKey).toBe('TRK-901');
		expect(toasts(jar)).toEqual([{ level: 'success', message: 'Filed on the board.' }]);
		expect(((await load(loadEvent())) as { stuck: unknown[] }).stuck).toEqual([]);
	});

	it('logs the retry on the student, under the admin, either way it went', async () => {
		await unfiled(5);
		actingAs(db, '9990001');

		trkCreates({ refusal: 'Course is not valid.' });
		await actions.retry(retryEvent('req-1'));
		trkCreates({ key: 'TRK-901' });
		await actions.retry(retryEvent('req-1'));

		const logged = (await db.select().from(activityLogTable)).filter(
			(entry) => entry.event === 'request.filing-retried'
		);
		expect(logged.map((entry) => [entry.cid, entry.actor, entry.detail?.note]).sort()).toEqual([
			['1000100', '9990001', 'Filed on the board'],
			['1000100', '9990001', 'Jira refused it again']
		]);
	});

	it('says so in the panel when Jira refuses it again, and raises no toast', async () => {
		await unfiled(5);
		trkCreates({ refusal: 'Course is not valid.' });
		const jar = cookieJar();

		expect(await actions.retry(retryEvent('req-1', jar))).toMatchObject({
			status: 502,
			data: {
				retryError:
					'Jira refused it again. The reason is shown on the request below; it is back in the queue and will be retried.'
			}
		});
		expect(await row('req-1')).toMatchObject({
			jiraIssueKey: null,
			jiraSyncAttempts: 1,
			jiraSyncError:
				'Jira POST /issue returned 400: {"errorMessages":["Course is not valid."],"errors":{}}'
		});
		expect(toasts(jar)).toEqual([]);
	});

	it('says so when the request is already on the board', async () => {
		await unfiled(5);
		await db
			.update(enrollmentsTable)
			.set({ jiraIssueKey: 'TRK-902' })
			.where(eq(enrollmentsTable.id, 'req-1'));
		const created = trkCreates({ key: 'TRK-903' });
		const jar = cookieJar();

		expect(await actions.retry(retryEvent('req-1', jar))).toMatchObject({
			status: 409,
			data: { retryError: 'That request is already on the board, or was withdrawn.' }
		});
		expect(created).toEqual([]);
		expect(toasts(jar)).toEqual([]);
	});
});

describe('/admin roster hold', () => {
	const HOUR = 60 * 60 * 1000;
	const START = new Date('2026-10-26T03:30:00Z');
	const at = (hours: number) => new Date(START.getTime() + hours * HOUR);

	// Manages students and nothing more: not a training admin.
	const studentsOnly = {
		session: { user: { cid: '9990002' }, roles: [Role.STUDENTS] }
	};

	let db: Database;

	const cids = (from: number, to: number) =>
		Array.from({ length: to - from + 1 }, (_, i) => 1000000 + from + i);

	function vatusaAnswers(list: number[]) {
		vi.mocked(fetchRoster).mockResolvedValueOnce(
			list.map(
				(cid) =>
					({
						cid,
						fname: `First${cid}`,
						lname: 'Tester',
						rating: 2,
						rating_short: 'S1',
						membership: 'home',
						facility: 'ZID',
						flag_homecontroller: true
					}) as unknown as VatusaRosterMember
			)
		);
	}

	function form(held: string[]): Request {
		const data = new FormData();
		for (const cid of held) data.append('cid', cid);
		return { formData: async () => data } as unknown as Request;
	}

	function loadEvent(locals: object) {
		return {
			locals: { ...locals, db },
			platform: { env: {} }
		} as unknown as Parameters<typeof load>[0];
	}

	function actionEvent(locals: object, held: string[], jar = cookieJar()) {
		return {
			locals: { ...locals, db },
			request: form(held),
			cookies: jar.cookies
		} as unknown as Parameters<typeof actions.applyRosterHold>[0];
	}

	async function keys(): Promise<string[]> {
		return (await db.select().from(syncStateTable)).map((row) => row.key).sort();
	}

	// 160 members (limit 8); 10 go missing, so the hold opens.
	async function openHold() {
		vatusaAnswers(cids(1, 160));
		await syncRoster(db, at(-1));
		vatusaAnswers(cids(1, 150));
		await expect(syncRoster(db, at(0))).rejects.toThrow();
	}

	beforeEach(() => {
		vi.mocked(fetchRoster).mockReset();
		db = testDb();
		// The action syncs at the current time; an hour into the hold.
		vi.useFakeTimers({ toFake: ['Date'], now: at(1) });
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it('shows no hold when there is none', async () => {
		const data = (await load(loadEvent(admin))) as { rosterHold: unknown };
		expect(data.rosterHold).toBeNull();
	});

	it('shows when the hold started, when it applies, and who it holds, by name', async () => {
		await openHold();
		const data = (await load(loadEvent(admin))) as {
			rosterHold: { startedAt: Date; appliesAt: Date; members: { cid: string; name: string }[] };
		};
		expect(data.rosterHold.startedAt).toEqual(START);
		expect(data.rosterHold.appliesAt).toEqual(at(24));
		expect(data.rosterHold.members).toHaveLength(10);
		expect(data.rosterHold.members[0]).toEqual({ cid: '1000151', name: 'First1000151 Tester' });
	});

	it('refuses a manager of students, and writes nothing', async () => {
		await openHold();
		const before = await keys();
		await expect(async () =>
			actions.applyRosterHold(actionEvent(studentsOnly, ['1000151']))
		).rejects.toMatchObject({ status: 303, location: '/' });
		expect(await keys()).toEqual(before);
	});

	it('says so when the hold has cleared since the page loaded', async () => {
		const jar = cookieJar();
		const result = await actions.applyRosterHold(actionEvent(admin, ['1000151'], jar));
		expect(result).toMatchObject({
			status: 409,
			data: { holdError: "There's no held roster change any more." }
		});
		expect(await keys()).toEqual([]);
		expect(toasts(jar)).toEqual([]);
	});

	it('applies the shown CIDs and says how many were removed, in a toast', async () => {
		await openHold();
		vatusaAnswers(cids(1, 150));
		const jar = cookieJar();
		const result = await actions.applyRosterHold(
			actionEvent(admin, cids(151, 160).map(String), jar)
		);
		expect(result).toBeUndefined();
		expect(toasts(jar)).toEqual([
			{ level: 'success', message: 'Applied: 10 members removed from the roster.' }
		]);
		expect(await keys()).toEqual([]);
		expect(((await load(loadEvent(admin))) as { rosterHold: unknown }).rosterHold).toBeNull();
	});

	it('keeps the hold when someone else has gone missing since the page loaded', async () => {
		await openHold();
		vatusaAnswers(cids(1, 149));
		const jar = cookieJar();
		const result = await actions.applyRosterHold(
			actionEvent(admin, cids(151, 160).map(String), jar)
		);
		expect(result).toMatchObject({
			status: 409,
			data: {
				holdError:
					'The roster changed since you looked: 1 more are missing. Check the list and apply again.'
			}
		});
		expect(await keys()).toEqual(['roster-removal-hold']);
		expect(toasts(jar)).toEqual([]);
	});
});
