import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database } from '$lib/server/db';
import { testDb } from '$lib/server/test-db';
import { certificationsTable } from '$lib/db/schema/certifications';
import {
	atcSessionChecksTable,
	atcSessionsTable,
	currencyExemptionsTable
} from '$lib/db/schema/currency';
import { enrollmentsTable } from '$lib/db/schema/enrollments';
import { rosterMembersTable } from '$lib/db/schema/roster';
import type { CurrencyRow } from '$lib/server/currency';
import { CMS_ENV, fakeCms } from '$lib/testing/cms';
import { answerOf, formEvent, loadEvent, thrownBy } from '$lib/testing/event';
import { routeFetch } from '$lib/testing/fetch';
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

describeNamedActions('/admin/currency', actions, ['message', 'exempt', 'clearExemption']);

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
				formEvent(form({ message: 'Log some time.' }, ['1000100', '1000101', '9999999']), {
					db,
					session: admin,
					env
				})
			)
		);

		expect(answer).toEqual({
			messaged: { sent: 1, noAccount: ['Pat 1000101'], failed: [] }
		});
		expect(larry.direct).toHaveLength(1);
		expect(larry.direct[0]).toMatchObject({ cid: '1000100' });
		expect(JSON.stringify(larry.direct[0])).toContain('Log some time.');
	});

	it('refuses a message with nobody selected, or nothing to say', async () => {
		const larry = fakeLarry();
		const given = { db, session: admin, env: { LARRY: larry.binding } };
		expect(
			await answerOf(() => actions.message(formEvent(form({ message: 'Hello' }, []), given)))
		).toMatchObject({ status: 400 });
		expect(
			await answerOf(() => actions.message(formEvent(form({ message: '  ' }, ['1000100']), given)))
		).toMatchObject({ status: 400 });
		expect(larry.direct).toEqual([]);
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
		for (const action of [actions.message, actions.exempt, actions.clearExemption]) {
			expect(
				await thrownBy(() =>
					action(formEvent(form({}, ['1000100']), { db, session: staff }) as never)
				)
			).toMatchObject({ status: 303 });
		}
	});
});
