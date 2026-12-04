import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import type { Database } from '$lib/server/db';
import { testDb } from '$lib/server/test-db';
import { activityLogTable } from '$lib/db/schema/activity-log';
import { courseGradesheetsTable } from '$lib/db/schema/courses';
import { CMS_ENV, fakeCms, fakeEdition, fakeGradePoint, fakeScale } from '$lib/testing/cms';
import { routeFetch } from '$lib/testing/fetch';
import { cookieJar, testSession } from '$lib/testing/identity';
import { describeNamedActions } from '$lib/testing/named-actions';
import { Role } from '$lib/utils/permissions';
import { actions, load } from './+page.server';

describeNamedActions('/stats/courses/[code]', actions, ['switch']);

const TOAST_COOKIE = 'centerline-toasts';
const NOON = new Date('2026-11-20T12:00:00Z');
const LATER = new Date('2026-11-20T12:30:00Z');

const admin = testSession({ cid: '9870011', name: 'Mo Ferris' }, [Role.ADMIN]);
const otherAdmin = testSession({ cid: '9870012', name: 'Sol Marker' }, [Role.ADMIN]);
// Working the waitlist and the teacher roster is not running the courses.
const staff = testSession({ cid: '9870013', name: 'Kit Lane' }, [
	Role.STUDENTS,
	Role.TEACHERS,
	Role.CERTIFICATIONS
]);

/** A-GC's made-up edition 1, on a four-point scale numbered 1 to 4. */
const edition = () => fakeEdition({ course: { code: 'A-GC' } });

let db: Database;

beforeEach(() => {
	db = testDb();
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(NOON);
	vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

/** The CMS holding these editions (A-GC's edition 1 unless given), behind `fetch`. */
function cmsWith(editions = [edition()]) {
	const cms = fakeCms({ editions, courses: [{ code: 'A-GC', title: 'Made-up course A-GC' }] });
	vi.stubGlobal('fetch', routeFetch(cms));
	return cms;
}

function open(code: string, session = admin, env: object = CMS_ENV) {
	return load({
		locals: { session, db },
		params: { code },
		platform: { env },
		url: new URL(`https://training.test/stats/courses/${code}`)
	} as unknown as Parameters<typeof load>[0]);
}

function flip(
	code: string,
	on: boolean,
	{ session = admin, jar = cookieJar(), env = CMS_ENV as object } = {}
) {
	const data = new FormData();
	if (on) data.set('on', 'on');
	return actions.switch({
		locals: { session, db },
		params: { code },
		platform: { env },
		request: { formData: async () => data },
		cookies: jar.cookies
	} as unknown as Parameters<typeof actions.switch>[0]);
}

/** The toasts an action raised, as `<Toaster>` reads them from the cookie. */
function toasts(jar: ReturnType<typeof cookieJar>) {
	const last = jar.set.filter((cookie) => cookie.name === TOAST_COOKIE).at(-1);
	return last ? JSON.parse(last.value) : [];
}

const rows = () => db.select().from(courseGradesheetsTable);
/** The switch's entries in the activity log (the migrations put teachers' entries there too). */
const logged = () =>
	db
		.select()
		.from(activityLogTable)
		.where(eq(activityLogTable.event, 'course.gradesheets'))
		.orderBy(activityLogTable.at);

describe('/stats/courses/[code] access', () => {
	const home = { status: 303, location: '/' };

	it('sends staff without training:admin home, before reading anything', async () => {
		const cms = cmsWith();

		await expect(async () => open('A-GC', staff)).rejects.toMatchObject(home);
		expect(cms.calls).toEqual([]);
	});

	it('checks again in the action, and changes nothing', async () => {
		cmsWith();

		await expect(async () => flip('A-GC', true, { session: staff })).rejects.toMatchObject(home);
		expect(await rows()).toEqual([]);
		expect(await logged()).toEqual([]);
	});

	it.each(['CUSTOM', 'X-NO'])('is a 404 for %s', async (code) => {
		cmsWith();

		await expect(async () => open(code)).rejects.toMatchObject({ status: 404 });
		await expect(async () => flip(code, true)).rejects.toMatchObject({ status: 404 });
		expect(await rows()).toEqual([]);
	});
});

describe('/stats/courses/[code] load', () => {
	it('shows a course never switched as off', async () => {
		cmsWith();

		expect(await open('A-GC')).toEqual({
			course: { code: 'A-GC', label: 'Advanced Ground Control (A-GC)' },
			on: false,
			edition: 'ready',
			editions: [{ id: 'a-gc-v1', label: 'Edition 1 (current)' }],
			chosen: 'a-gc-v1',
			report: null,
			unreadable: false
		});
	});

	it('shows a course switched on as on', async () => {
		cmsWith();
		await flip('A-GC', true);

		expect(await open('A-GC')).toMatchObject({ on: true, edition: 'ready' });
	});

	it('says a course has no published edition', async () => {
		cmsWith([]);

		expect(await open('A-GC')).toMatchObject({ on: false, edition: 'no-edition' });
	});

	it("says the CMS can't be read when it is down and no copy is kept", async () => {
		cmsWith().fail('down');

		expect(await open('A-GC')).toMatchObject({ on: false, edition: 'cms-unreadable' });
	});

	it('reads the kept copy when the CMS is down', async () => {
		const cms = cmsWith();
		await open('A-GC');
		cms.fail('down');
		vi.setSystemTime(LATER);

		expect(await open('A-GC')).toMatchObject({ edition: 'ready' });
	});

	it("says the CMS can't be read while its settings are unset", async () => {
		const cms = cmsWith();

		expect(await open('A-GC', admin, {})).toMatchObject({ edition: 'cms-unreadable' });
		expect(cms.calls).toEqual([]);
	});
});

describe('/stats/courses/[code] ?/switch', () => {
	it('switches a course on as a training admin, logs it and says so', async () => {
		cmsWith();
		const jar = cookieJar();

		expect(await flip('A-GC', true, { jar })).toBeUndefined();

		expect(await rows()).toEqual([
			{ course: 'A-GC', switchedOn: true, changedBy: '9870011', changedAt: NOON }
		]);
		expect(await logged()).toEqual([
			expect.objectContaining({
				cid: '9870011',
				actor: '9870011',
				event: 'course.gradesheets',
				detail: { from: 'off', to: 'on', note: 'A-GC' },
				at: NOON
			})
		]);
		expect(toasts(jar)).toEqual([
			expect.objectContaining({ level: 'success', message: 'Gradesheets are on for A-GC.' })
		]);
	});

	it('switches it off again, one row for the course and an entry for each change', async () => {
		cmsWith();
		await flip('A-GC', true);
		vi.setSystemTime(LATER);
		const jar = cookieJar();

		expect(await flip('A-GC', false, { session: otherAdmin, jar })).toBeUndefined();

		expect(await rows()).toEqual([
			{ course: 'A-GC', switchedOn: false, changedBy: '9870012', changedAt: LATER }
		]);
		expect((await logged()).map((entry) => [entry.actor, entry.detail])).toEqual([
			['9870011', { from: 'off', to: 'on', note: 'A-GC' }],
			['9870012', { from: 'on', to: 'off', note: 'A-GC' }]
		]);
		expect(toasts(jar)).toEqual([
			expect.objectContaining({ level: 'success', message: 'Gradesheets are off for A-GC.' })
		]);
	});

	it('keeps each course its own switch', async () => {
		cmsWith([edition(), fakeEdition({ course: { code: 'S-LC' } })]);
		await flip('S-LC', true);

		expect(await open('A-GC')).toMatchObject({ on: false });
		expect(await open('S-LC')).toMatchObject({ on: true });
	});

	it("refuses to switch on while a point of the current edition's scale has no number", async () => {
		const scale = fakeScale({
			name: 'Made-up Halves',
			points: [fakeGradePoint(1), fakeGradePoint(2, { number: null })]
		});
		// The edition before it was numbered throughout: only the current one counts.
		cmsWith([edition(), fakeEdition({ course: { code: 'A-GC' }, version: { number: 2 }, scale })]);
		const jar = cookieJar();

		expect(await flip('A-GC', true, { jar })).toMatchObject({
			status: 409,
			data: {
				switchError: "Made-up Halves has points with no number, so grades can't be averaged."
			}
		});
		expect(await rows()).toEqual([]);
		expect(await logged()).toEqual([]);
		expect(toasts(jar)).toEqual([]);
	});

	it('refuses to switch on a course with no published edition', async () => {
		cmsWith([]);

		expect(await flip('A-GC', true)).toMatchObject({
			status: 409,
			data: { switchError: 'This course has no published edition.' }
		});
		expect(await rows()).toEqual([]);
	});

	it('refuses to switch on while the CMS is down and no copy is kept', async () => {
		cmsWith().fail('down');

		expect(await flip('A-GC', true)).toMatchObject({
			status: 503,
			data: { switchError: "The CMS can't be read right now. Try again." }
		});
		expect(await rows()).toEqual([]);
		expect(await logged()).toEqual([]);
	});

	it('refuses to switch on while the CMS settings are unset', async () => {
		cmsWith();

		expect(await flip('A-GC', true, { env: {} })).toMatchObject({
			status: 503,
			data: { switchError: "The CMS can't be read right now. Try again." }
		});
		expect(await rows()).toEqual([]);
	});

	it('switches on from the kept copy while the CMS is down', async () => {
		const cms = cmsWith();
		await open('A-GC');
		cms.fail('down');
		vi.setSystemTime(LATER);

		expect(await flip('A-GC', true)).toBeUndefined();
		expect(await rows()).toMatchObject([{ course: 'A-GC', switchedOn: true }]);
	});

	it('never refuses switching off, and does not ask the CMS', async () => {
		const cms = cmsWith();
		await flip('A-GC', true);
		cms.fail('down');
		vi.setSystemTime(LATER);
		const asked = cms.calls.length;

		expect(await flip('A-GC', false, { env: {} })).toBeUndefined();
		expect(await rows()).toMatchObject([{ course: 'A-GC', switchedOn: false }]);
		expect(cms.calls).toHaveLength(asked);
	});

	it('lets the last save win over one made since the page loaded', async () => {
		cmsWith();
		// Both admins loaded the page with the switch off; the other one saved first.
		await flip('A-GC', true, { session: otherAdmin });
		vi.setSystemTime(LATER);

		expect(await flip('A-GC', false)).toBeUndefined();

		expect(await rows()).toEqual([
			{ course: 'A-GC', switchedOn: false, changedBy: '9870011', changedAt: LATER }
		]);
	});

	it('changes nothing when the switch is already what the save asks for', async () => {
		cmsWith();
		await flip('A-GC', true, { session: otherAdmin });
		vi.setSystemTime(LATER);

		expect(await flip('A-GC', true)).toBeUndefined();

		expect(await rows()).toEqual([
			{ course: 'A-GC', switchedOn: true, changedBy: '9870012', changedAt: NOON }
		]);
		expect(await logged()).toHaveLength(1);
	});
});
