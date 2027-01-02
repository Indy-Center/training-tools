import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database } from '$lib/server/db';
import { testDb } from '$lib/server/test-db';
import { activityLogTable } from '$lib/db/schema/activity-log';
import { certificationsTable } from '$lib/db/schema/certifications';
import {
	atcSessionChecksTable,
	atcSessionsTable,
	currencyExemptionsTable
} from '$lib/db/schema/currency';
import { enrollmentsTable } from '$lib/db/schema/enrollments';
import { rosterMembersTable } from '$lib/db/schema/roster';
import { syncStateTable } from '$lib/db/schema/sync-state';
import type { CurrencyRow } from '$lib/server/currency';
import { CMS_ENV, fakeCms } from '$lib/testing/cms';
import { answerOf, formEvent, loadEvent, thrownBy } from '$lib/testing/event';
import { routeFetch, type FakeService } from '$lib/testing/fetch';
import { cookieJar, testSession } from '$lib/testing/identity';
import { fakeLarry } from '$lib/testing/larry';
import { describeNamedActions } from '$lib/testing/named-actions';
import { ADMIN, rosterMember } from '$lib/testing/seed';
import { Role } from '$lib/utils/permissions';
import { actions, load } from './+page.server';

// The fake catalogue's positions are XXX_GND and XXX_TWR.
const admin = testSession(ADMIN, [Role.ADMIN]);
const staff = testSession({ cid: '9870013', name: 'Kit Lane' }, [
	Role.STUDENTS,
	Role.TEACHERS,
	Role.CERTIFICATIONS
]);
const LONG_AGO = new Date('2024-01-01T00:00:00Z');

let db: Database;

beforeEach(() => {
	db = testDb();
	vi.stubGlobal('fetch', routeFetch(fakeCms()));
	vi.useFakeTimers({ now: new Date('2027-01-03T12:00:00Z') });
});

let connection = 0;

/** A member whose sessions have been read, with hours on a catalogue position in Q4 2026. */
async function member(
	cid: string,
	given: {
		hours?: number;
		membership?: 'home' | 'visit';
		certified?: Date | null;
		email?: string;
		unread?: boolean;
		joined?: Date;
	} = {}
) {
	const { hours = 0, membership = 'home', certified = LONG_AGO } = given;
	await db.insert(rosterMembersTable).values(
		rosterMember({
			cid,
			lastName: cid,
			membership,
			email: given.email,
			facilityJoinedAt: '2024-01-01T00:00:00+00:00',
			rosterJoinedAt: given.joined ?? null
		})
	);
	if (certified) {
		await db.insert(certificationsTable).values({
			id: `cert-${cid}`,
			cid,
			code: 'S-GC',
			kind: 'certification',
			grantBasis: 'manual',
			grantedAt: certified
		});
	}
	if (!given.unread) await db.insert(atcSessionChecksTable).values({ cid, checkedAt: new Date() });
	if (hours > 0) {
		const startedAt = new Date('2026-11-01T00:00:00Z');
		await db.insert(atcSessionsTable).values({
			cid,
			connectionId: ++connection,
			callsign: 'XXX_1_TWR',
			startedAt,
			endedAt: new Date(startedAt.getTime() + hours * 3_600_000)
		});
	}
}

type Report = {
	quarter: { id: string; label: string };
	underWay: boolean;
	quarters: { id: string }[];
	rows: CurrencyRow[];
	positionsUnreadable: boolean;
	read: { members: number; checked: number };
};

async function open(quarter: string | null = '2026-Q4', session = admin) {
	const url = new URL(
		`https://training.test/admin/currency${quarter ? `?quarter=${quarter}` : ''}`
	);
	return (await load(loadEvent({ db, session, env: CMS_ENV, url }))) as Report;
}

const standings = (report: Report) =>
	Object.fromEntries(report.rows.map((row) => [row.cid, row.standing]));

describe('/admin/currency', () => {
	it('turns away anyone but a training admin', async () => {
		expect(await thrownBy(open('2026-Q4', staff))).toMatchObject({ status: 303, location: '/' });
	});

	it('opens on the quarter under way, and lists back to the first reported', async () => {
		const report = await open(null);
		expect(report.quarter.id).toBe('2027-Q1');
		expect(report.underWay).toBe(true);
		expect(report.quarters.map((q) => q.id)).toEqual(['2027-Q1', '2026-Q4']);
	});

	it('shows a finished quarter when asked, and the current one for anything else', async () => {
		expect((await open('2026-Q4')).underWay).toBe(false);
		expect((await open('2026-Q3')).quarter.id).toBe('2027-Q1');
		expect((await open('nonsense')).quarter.id).toBe('2027-Q1');
	});

	it('holds home controllers to three hours and visitors to one', async () => {
		await member('1000100', { hours: 3 });
		await member('1000101', { hours: 2.5 });
		await member('1000102', { hours: 1, membership: 'visit' });
		await member('1000103', { hours: 0.5, membership: 'visit' });

		const report = await open();

		expect(standings(report)).toEqual({
			'1000100': { status: 'current' },
			'1000101': { status: 'not-current' },
			'1000102': { status: 'current' },
			'1000103': { status: 'not-current' }
		});
		expect(report.rows.find((row) => row.cid === '1000101')).toMatchObject({
			hours: 2.5,
			required: 3
		});
	});

	it('counts only the quarter asked for', async () => {
		await member('1000100', { hours: 4 });
		const report = await open('2027-Q1');
		expect(report.rows[0]).toMatchObject({ hours: 0, standing: { status: 'not-current' } });
	});

	it('exempts the new, the newly certified, those in training and those staff exempted', async () => {
		await member('1000100', { joined: new Date('2026-11-01T00:00:00Z') });
		await member('1000101', { certified: new Date('2026-12-01T00:00:00Z') });
		await member('1000102', { certified: null });
		await db.insert(enrollmentsTable).values({
			id: 'req-1',
			cid: '1000102',
			course: 'S-GC',
			status: 'waitlist',
			submittedName: 'Pat 1000102'
		});
		await member('1000103', { certified: null });
		await member('1000104');
		await db
			.insert(currencyExemptionsTable)
			.values({ cid: '1000104', note: 'LOA until June', setBy: ADMIN.cid, setAt: new Date() });

		const report = await open();

		expect(standings(report)).toEqual({
			'1000100': { status: 'exempt', reason: 'new' },
			'1000101': { status: 'exempt', reason: 'newly-certified' },
			'1000102': { status: 'exempt', reason: 'in-training' },
			'1000103': { status: 'not-current', reason: 'not-enrolled' },
			'1000104': { status: 'exempt', reason: 'staff' }
		});
		expect(report.rows.find((row) => row.cid === '1000104')?.exemptionNote).toBe('LOA until June');
	});

	it('does not count a closed request as training', async () => {
		await member('1000100', { certified: null });
		await db.insert(enrollmentsTable).values({
			id: 'req-1',
			cid: '1000100',
			course: 'S-GC',
			status: 'withdrawn',
			submittedName: 'Pat 1000100'
		});
		expect(standings(await open())).toEqual({
			'1000100': { status: 'not-current', reason: 'not-enrolled' }
		});
	});

	it('cannot say for a controller whose sessions are unread', async () => {
		await member('1000100', { unread: true });
		await member('1000101');
		const report = await open();
		expect(report.rows[0]).toMatchObject({ hours: null, standing: { status: 'unknown' } });
		expect(report.read).toMatchObject({ members: 2, checked: 1 });
	});

	it('counts no hours while the CMS gives no positions', async () => {
		await member('1000100', { hours: 5 });
		const report = (await load(
			loadEvent({
				db,
				session: admin,
				env: {},
				url: new URL('https://training.test/admin/currency?quarter=2026-Q4')
			})
		)) as Report;
		expect(report.positionsUnreadable).toBe(true);
		expect(report.rows[0]).toMatchObject({ hours: null, standing: { status: 'unknown' } });
	});

	it('leaves out anyone off the roster, and carries the email on file', async () => {
		await member('1000100', { email: 'pat@example.test' });
		await db
			.insert(rosterMembersTable)
			.values(rosterMember({ cid: '1000101', removedAt: new Date('2026-12-01T00:00:00Z') }));
		const report = await open();
		expect(report.rows.map((row) => [row.cid, row.email])).toEqual([
			['1000100', 'pat@example.test']
		]);
	});
});

describeNamedActions('/admin/currency', actions, [
	'message',
	'markEmailed',
	'exempt',
	'remove',
	'clearExemption'
]);

function form(fields: Record<string, string>, cids: string[]) {
	const data = new FormData();
	for (const [name, value] of Object.entries(fields)) data.set(name, value);
	for (const cid of cids) data.append('cid', cid);
	return data;
}

describe('/admin/currency actions', () => {
	it('messages the selected controllers on Discord and names who has no account', async () => {
		await member('1000100');
		await member('1000101');
		const larry = fakeLarry({ noAccount: ['1000101'] });
		const env = { ...CMS_ENV, LARRY: larry.binding };

		const answer = await answerOf(() =>
			actions.message(
				formEvent(
					form({ quarter: '2026-Q4', message: 'Log some time.' }, [
						'1000100',
						'1000101',
						'9999999'
					]),
					{ db, session: admin, env }
				)
			)
		);

		expect(answer).toEqual({
			messaged: { sent: 1, noAccount: ['Pat 1000101'], failed: [] }
		});
		expect(larry.direct).toHaveLength(1);
		expect(larry.direct[0]).toMatchObject({ cid: '1000100' });
		expect(JSON.stringify(larry.direct[0])).toContain('Log some time.');

		// Only the one it reached is stamped, and only on that quarter's report.
		const now = new Date('2027-01-03T12:00:00Z');
		expect((await open('2026-Q4')).rows).toMatchObject([
			{ cid: '1000100', messagedAt: now, emailedAt: null },
			{ cid: '1000101', messagedAt: null, emailedAt: null }
		]);
		expect((await open('2027-Q1')).rows).toMatchObject([
			{ messagedAt: null },
			{ messagedAt: null }
		]);
	});

	it('refuses a message with nobody selected, nothing to say, or no quarter', async () => {
		await member('1000100');
		const larry = fakeLarry();
		const given = { db, session: admin, env: { LARRY: larry.binding } };
		for (const fields of [
			form({ quarter: '2026-Q4', message: 'Hello' }, []),
			form({ quarter: '2026-Q4', message: '  ' }, ['1000100']),
			form({ message: 'Hello' }, ['1000100']),
			form({ quarter: '2031-Q1', message: 'Hello' }, ['1000100'])
		]) {
			expect(await answerOf(() => actions.message(formEvent(fields, given)))).toMatchObject({
				status: 400
			});
		}
		expect(larry.direct).toEqual([]);
	});

	it('marks the selected as emailed for the quarter, the latest time kept', async () => {
		await member('1000100');
		await member('1000101');
		const jar = cookieJar();
		const given = { db, session: admin, cookies: jar.cookies };

		await actions.markEmailed(
			formEvent(form({ quarter: '2026-Q4' }, ['1000100', '9999999']), given)
		);
		expect(jar.toasts().at(-1)?.message).toBe('Marked 1 controller as emailed.');
		vi.setSystemTime(new Date('2027-01-05T12:00:00Z'));
		await actions.markEmailed(formEvent(form({ quarter: '2026-Q4' }, ['1000100']), given));

		expect((await open('2026-Q4')).rows).toMatchObject([
			{ cid: '1000100', emailedAt: new Date('2027-01-05T12:00:00Z'), messagedAt: null },
			{ cid: '1000101', emailedAt: null }
		]);
		expect(
			await answerOf(() => actions.markEmailed(formEvent(form({}, ['1000100']), given)))
		).toMatchObject({ status: 400 });
		expect(
			await answerOf(() => actions.markEmailed(formEvent(form({ quarter: '2026-Q4' }, []), given)))
		).toMatchObject({ status: 400 });
	});

	it('exempts the selected with a note, and clears it again', async () => {
		await member('1000100');
		await member('1000101');

		const jar = cookieJar();
		const given = { db, session: admin, cookies: jar.cookies };

		await actions.exempt(
			formEvent(form({ note: 'LOA until June' }, ['1000100', '1000101']), given)
		);
		expect(jar.toasts().at(-1)?.message).toBe('Exempted 2 controllers.');
		expect(await db.select().from(currencyExemptionsTable)).toMatchObject([
			{ cid: '1000100', note: 'LOA until June', setBy: ADMIN.cid },
			{ cid: '1000101', note: 'LOA until June', setBy: ADMIN.cid }
		]);

		await actions.clearExemption(formEvent(form({}, ['1000100']), given));
		expect((await db.select().from(currencyExemptionsTable)).map((row) => row.cid)).toEqual([
			'1000101'
		]);
	});

	it('asks for a note before exempting anyone', async () => {
		await member('1000100');
		expect(
			await answerOf(() =>
				actions.exempt(formEvent(form({ note: '' }, ['1000100']), { db, session: admin }))
			)
		).toMatchObject({ status: 400 });
		expect(await db.select().from(currencyExemptionsTable)).toEqual([]);
	});

	it('turns away anyone but a training admin from every action', async () => {
		for (const action of [
			actions.message,
			actions.markEmailed,
			actions.exempt,
			actions.remove,
			actions.clearExemption
		]) {
			expect(
				await thrownBy(() =>
					action(formEvent(form({}, ['1000100']), { db, session: staff }) as never)
				)
			).toMatchObject({ status: 303 });
		}
	});
});

/** VATUSA's two roster removals: what was asked, and a refusal per CID. */
function fakeVatusaRoster(refuse: Record<string, { status: number; msg: string }> = {}) {
	const calls: { path: string; method?: string; reason: string | null; by: string | null }[] = [];
	const service: FakeService = {
		origin: 'https://api.vatusa.net',
		fetch: async (input, init) => {
			const url = new URL(String(input));
			const body = new URLSearchParams(String(init?.body ?? ''));
			calls.push({
				path: url.pathname,
				method: init?.method,
				reason: body.get('reason'),
				by: body.get('by')
			});
			const refusal = refuse[url.pathname.split('/').at(-1) ?? ''];
			return refusal
				? Response.json({ data: { status: 'error', msg: refusal.msg } }, { status: refusal.status })
				: Response.json({ data: { status: 'OK' } });
		}
	};
	return { calls, service };
}

describe('/admin/currency ?/remove', () => {
	const LIVE = { ...CMS_ENV, CTRS_SUBMIT: 'live', VATUSA_API_KEY: 'key' };
	const REASON = 'Did not meet the activity requirement for Q4 2026.';

	/** Who the roster sync has been told to expect gone. */
	const expectedGone = async () => {
		const rows = await db.select().from(syncStateTable);
		const row = rows.find(({ key }) => key === 'roster-expected-departures');
		return Object.keys(JSON.parse(row?.value ?? '{}')).sort();
	};
	const removalsLogged = async () =>
		(await db.select().from(activityLogTable)).filter((entry) => entry.event === 'roster.removed');

	function remove(cids: string[], given: { env?: object; quarter?: string; reason?: string } = {}) {
		return answerOf(() =>
			actions.remove(
				formEvent(
					form({ quarter: given.quarter ?? '2026-Q4', reason: given.reason ?? REASON }, cids),
					{ db, session: admin, env: given.env ?? LIVE }
				)
			)
		);
	}

	it('removes those Not current on VATUSA, each by its own call, and logs the reason', async () => {
		await member('1000100');
		await member('1000101', { membership: 'visit' });
		const vatusa = fakeVatusaRoster();
		vi.stubGlobal('fetch', routeFetch(fakeCms(), vatusa.service));

		expect(await remove(['1000100', '1000101'])).toEqual({
			removal: { removed: 2, gone: [], skipped: [], failed: [], untried: 0, stopped: null }
		});
		expect(vatusa.calls).toEqual([
			{ path: '/v2/facility/ZID/roster/1000100', method: 'DELETE', reason: REASON, by: ADMIN.cid },
			{
				path: '/v2/facility/ZID/roster/manageVisitor/1000101',
				method: 'DELETE',
				reason: REASON,
				by: null
			}
		]);
		expect(await removalsLogged()).toMatchObject([
			{
				cid: '1000100',
				event: 'roster.removed',
				actor: ADMIN.cid,
				detail: { note: 'Not current for Q4 2026', reason: REASON }
			},
			{ cid: '1000101', event: 'roster.removed' }
		]);
		// The mirror is the roster sync's to change, and it is told who to expect gone.
		expect(Object.keys(standings(await open()))).toEqual(['1000100', '1000101']);
		expect(await expectedGone()).toEqual(['1000100', '1000101']);
	});

	it('leaves alone anyone current, exempt, unread or off the roster, whatever was sent', async () => {
		await member('1000100', { hours: 3 });
		await member('1000101', { certified: new Date('2026-11-15T00:00:00Z') });
		await member('1000102', { unread: true });
		const vatusa = fakeVatusaRoster();
		vi.stubGlobal('fetch', routeFetch(fakeCms(), vatusa.service));

		expect(await remove(['1000100', '1000101', '1000102', '9999999'])).toMatchObject({
			removal: { removed: 0, skipped: ['Pat 1000100', 'Pat 1000101', 'Pat 1000102', '9999999'] }
		});
		expect(vatusa.calls).toEqual([]);
	});

	it('names who VATUSA already had off the roster and who it refused', async () => {
		await member('1000100');
		await member('1000101', { membership: 'visit' });
		await member('1000102');
		const vatusa = fakeVatusaRoster({
			'1000100': { status: 404, msg: 'User not found or not in facility' },
			'1000101': { status: 422, msg: 'User is not visiting this facility' },
			'1000102': { status: 500, msg: 'Server Error' }
		});
		vi.stubGlobal('fetch', routeFetch(fakeCms(), vatusa.service));

		expect(await remove(['1000100', '1000101', '1000102'])).toEqual({
			removal: {
				removed: 0,
				gone: ['Pat 1000100', 'Pat 1000101'],
				skipped: [],
				failed: ['Pat 1000102 (Server Error)'],
				untried: 0,
				stopped: null
			}
		});
		expect(await removalsLogged()).toEqual([]);
		// Those already gone are expected too; the one refused is not.
		expect(await expectedGone()).toEqual(['1000100', '1000101']);
	});

	it('stops at once when VATUSA will not take the admin as the ATM or DATM', async () => {
		await member('1000100');
		await member('1000101');
		const vatusa = fakeVatusaRoster({ '1000100': { status: 400, msg: 'Invalid staff CID' } });
		vi.stubGlobal('fetch', routeFetch(fakeCms(), vatusa.service));

		expect(await remove(['1000100', '1000101'])).toMatchObject({
			removal: {
				removed: 0,
				failed: ['Pat 1000100 (Invalid staff CID)'],
				untried: 1,
				stopped: expect.stringContaining('ATM or DATM')
			}
		});
		expect(vatusa.calls).toHaveLength(1);
	});

	it('stops after three refusals in a row', async () => {
		const cids = ['1000100', '1000101', '1000102', '1000103'];
		for (const cid of cids) await member(cid);
		const down = { status: 503, msg: 'Service Unavailable' };
		const vatusa = fakeVatusaRoster(Object.fromEntries(cids.map((cid) => [cid, down])));
		vi.stubGlobal('fetch', routeFetch(fakeCms(), vatusa.service));

		expect(await remove(cids)).toMatchObject({
			removal: { removed: 0, untried: 1, stopped: 'VATUSA refused 3 in a row.' }
		});
		expect(vatusa.calls).toHaveLength(3);
	});

	it('removes nobody while the quarter is under way, in test mode, or with no key', async () => {
		await member('1000100');
		const vatusa = fakeVatusaRoster();
		vi.stubGlobal('fetch', routeFetch(fakeCms(), vatusa.service));

		for (const given of [
			{ quarter: '2027-Q1' },
			{ quarter: '2031-Q1' },
			{ quarter: '' },
			{ env: { ...LIVE, CTRS_SUBMIT: 'test' } },
			{ env: { ...CMS_ENV, VATUSA_API_KEY: 'key' } },
			{ env: { ...LIVE, VATUSA_API_KEY: '' } },
			{ env: { CTRS_SUBMIT: 'live', VATUSA_API_KEY: 'key' } },
			{ reason: ' ' },
			{ reason: 'x'.repeat(501) }
		]) {
			expect(await remove(['1000100'], given), JSON.stringify(given)).toMatchObject({
				status: 400
			});
		}
		expect(await remove([])).toMatchObject({ status: 400 });
		expect(vatusa.calls).toEqual([]);
	});
});
