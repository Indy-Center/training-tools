import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import type { Database } from '$lib/server/db';
import { testDb } from '$lib/server/test-db';
import { enrollmentsTable } from '$lib/db/schema/enrollments';
import { certificationsTable } from '$lib/db/schema/certifications';
import { rosterMembersTable } from '$lib/db/schema/roster';
import { routeFetch } from '$lib/testing/fetch';
import { testSession } from '$lib/testing/identity';
import { fakeLarry } from '$lib/testing/larry';
import { rosterMember } from '$lib/testing/seed';
import { fakeVatsim } from '$lib/testing/vatsim';
import { describeNamedActions } from '$lib/testing/named-actions';
import { actions, load } from './+page.server';

/**
 * Staff enrolling a controller: the page's load (who may, the refusal and the
 * warnings as they choose) and its action, on the in-memory D1 with VATSIM and
 * larry faked. Jira is left unconfigured, so the card is filed later. Every
 * person is made up.
 */

describeNamedActions('/waitlist/enroll', actions, ['enroll']);

const ADMIN = { cid: '3000001', name: 'Pat Admin' };
const STAFF = ['training:students:manage'];
const JO = '1000200';
const AT_AUDIT_OK = 'certification-update';

let db: Database;
let vatsim: ReturnType<typeof fakeVatsim>;
let larry: ReturnType<typeof fakeLarry>;
let pending: Promise<unknown>[];

beforeEach(async () => {
	db = testDb();
	vi.spyOn(console, 'error').mockImplementation(() => {});
	vi.spyOn(console, 'warn').mockImplementation(() => {});
	vatsim = fakeVatsim();
	larry = fakeLarry();
	pending = [];
	vi.stubGlobal('fetch', routeFetch(vatsim));
	await db.insert(rosterMembersTable).values([
		rosterMember({ cid: JO, firstName: 'Jo', lastName: 'Rivera', ratingShort: 'S1' }),
		rosterMember({
			cid: '1000201',
			firstName: 'Kit',
			lastName: 'Visitor',
			membership: 'visit',
			isHomeController: false
		}),
		rosterMember({ cid: '1000202', firstName: 'Gone', lastName: 'Away', removedAt: new Date() })
	]);
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

const platform = () =>
	({
		env: { LARRY: larry.binding },
		ctx: { waitUntil: (p: Promise<unknown>) => pending.push(p) }
	}) as unknown as App.Platform;

function visit(search = '', roles: string[] = STAFF) {
	return load({
		locals: { db, session: testSession(ADMIN, roles) },
		url: new URL(`https://training.test/waitlist/enroll${search}`),
		platform: platform()
	} as unknown as Parameters<typeof load>[0]) as Promise<any>;
}

function post(fields: Record<string, string>, roles: string[] = STAFF) {
	const body = new FormData();
	for (const [name, value] of Object.entries(fields)) body.set(name, value);
	return actions.enroll!({
		locals: { db, session: testSession(ADMIN, roles) },
		platform: platform(),
		request: new Request('https://training.test/waitlist/enroll?/enroll', {
			method: 'POST',
			body
		})
	} as unknown as Parameters<NonNullable<typeof actions.enroll>>[0]) as Promise<any>;
}

const rows = () => db.select().from(enrollmentsTable);
const hold = (code: string, kind: 'certification' | 'endorsement' = 'certification') =>
	db
		.insert(certificationsTable)
		.values({ id: `c-${code}`, cid: JO, code: code as 'S-GC', kind, grantBasis: 'manual' });
const ok = { cid: JO, course: 'S-GC', notificationPreference: 'discord', availability: '' };

describe('/waitlist/enroll: who may', () => {
	it('sends anyone without training:students:manage home', async () => {
		await expect(visit('', [])).rejects.toMatchObject({ status: 303, location: '/' });
		await expect(post(ok, [])).rejects.toMatchObject({ status: 303, location: '/' });
		expect(await rows()).toEqual([]);
	});
});

describe('/waitlist/enroll: the load', () => {
	it('offers everyone on the roster, home or visiting, and not who has left', async () => {
		const data = await visit();
		expect(data.people).toEqual([
			{ cid: '1000200', name: 'Jo Rivera' },
			{ cid: '1000201', name: 'Kit Visitor' }
		]);
		expect(data.courses.map((c: { code: string }) => c.code)).toContain('S-GC');
		expect(data.chosen).toBeNull();
	});

	it('names an open request as the student would see it', async () => {
		await post(ok);
		const data = await visit(`?cid=${JO}&course=A-GC`);
		expect(data.chosen.open).toEqual({ course: 'S-GC', name: 'Simple Ground Control' });
		expect(data.chosen.warnings).toEqual([]);
	});

	it('does not count a request at Audit', async () => {
		await post(ok);
		await db.update(enrollmentsTable).set({ status: AT_AUDIT_OK });
		const data = await visit(`?cid=${JO}&course=A-GC`);
		expect(data.chosen.open).toBeNull();
	});

	it('warns of what they do not hold, and does not refuse', async () => {
		const data = await visit(`?cid=${JO}&course=A-GC`);
		expect(data.chosen.open).toBeNull();
		expect(data.chosen.warnings).toEqual(["They don't hold S-GC, which A-GC asks for."]);
	});

	it('warns of consolidation hours short', async () => {
		await hold('S-GC');
		await hold('A-GC');
		await hold('S-LC', 'endorsement');
		vatsim = fakeVatsim({
			sessions: {
				[JO]: [{ callsign: 'IND_TWR', start: '2026-01-01T00:00:00Z', end: '2026-01-01T12:30:00Z' }]
			}
		});
		vi.stubGlobal('fetch', routeFetch(vatsim));
		const data = await visit(`?cid=${JO}&course=A-LC`);
		expect(data.chosen.warnings).toEqual(['They have 12.5 of the 30 consolidation hours.']);
	});

	it("says their hours can't be checked when VATSIM is down", async () => {
		await hold('S-GC');
		await hold('A-GC');
		await hold('S-LC', 'endorsement');
		vatsim.fail('down');
		const data = await visit(`?cid=${JO}&course=A-LC`);
		expect(data.chosen.warnings).toEqual(["Their hours can't be checked right now."]);
	});

	it('warns a visitor like anyone else', async () => {
		const data = await visit('?cid=1000201&course=A-GC');
		expect(data.chosen.warnings).toEqual(["They don't hold S-GC, which A-GC asks for."]);
	});
});

describe('/waitlist/enroll: enrolling', () => {
	it('files it as the student’s own is, told by Discord, with availability left empty', async () => {
		const result = await post(ok);
		await Promise.all(pending);
		expect(result).toEqual({
			enrolled: 'Jo Rivera is on the waitlist for Simple Ground Control, and has been told.'
		});
		const [row] = await rows();
		expect(row).toMatchObject({
			cid: JO,
			course: 'S-GC',
			status: 'waitlist',
			availability: null,
			notificationPreference: 'discord',
			agreedAt: null,
			agreedTermsVersion: null,
			enrolledBy: 'Pat Admin',
			submittedName: 'Jo Rivera',
			submittedRating: 'S1'
		});
		expect(row.jiraIssueKey).toBeNull();
		expect(larry.direct).toHaveLength(1);
		expect(larry.channel).toHaveLength(1);
	});

	it('stores what staff typed for availability', async () => {
		await post({ ...ok, availability: ' Weeknights ' });
		expect((await rows())[0].availability).toBe('Weeknights');
	});

	it('does not say they were told when they chose email', async () => {
		const result = await post({ ...ok, notificationPreference: 'email' });
		await Promise.all(pending);
		expect(result.enrolled).toBe('Jo Rivera is on the waitlist for Simple Ground Control.');
		expect(larry.direct).toHaveLength(0);
	});

	it('enrols a visitor', async () => {
		const result = await post({ ...ok, cid: '1000201' });
		expect(result.enrolled).toMatch(/^Kit Visitor is on the waitlist/);
	});

	it('enrols anyway when a requirement is not met', async () => {
		await post({ ...ok, course: 'T-RC' });
		expect(await rows()).toHaveLength(1);
	});

	it('refuses an open request, as the student would see it, and files nothing new', async () => {
		await post(ok);
		const again = await post({ ...ok, course: 'A-GC' });
		expect(again).toMatchObject({
			status: 409,
			data: { errors: { cid: 'Jo Rivera already has an open request for Simple Ground Control.' } }
		});
		expect(await rows()).toHaveLength(1);
	});

	it('refuses a paused request too', async () => {
		await post(ok);
		await db
			.update(enrollmentsTable)
			.set({ rosterRemovedAt: new Date(), status: 'removed' })
			.where(eq(enrollmentsTable.cid, JO));
		expect(await post({ ...ok, course: 'A-GC' })).toMatchObject({
			status: 409,
			data: { errors: { cid: 'Jo Rivera already has an open request for Simple Ground Control.' } }
		});
	});

	it('enrols someone whose request is at Audit', async () => {
		await post(ok);
		await db.update(enrollmentsTable).set({ status: AT_AUDIT_OK });
		const result = await post({ ...ok, course: 'A-GC' });
		expect(result.enrolled).toMatch(/Advanced Ground Control/);
		expect(await rows()).toHaveLength(2);
	});

	it('refuses each missing or wrong answer, and keeps what was typed', async () => {
		expect(
			await post({ cid: '', course: '', notificationPreference: '', availability: 'x' })
		).toMatchObject({
			status: 400,
			data: {
				errors: {
					cid: 'Choose a controller.',
					course: 'Choose a course.',
					notificationPreference: 'Choose how training staff should contact them.'
				},
				values: { availability: 'x' }
			}
		});
		expect(await post({ ...ok, cid: '9999999' })).toMatchObject({
			status: 400,
			data: { errors: { cid: 'Choose a controller from the roster.' } }
		});
		expect(await post({ ...ok, cid: '1000202' })).toMatchObject({ status: 400 });
		expect(await post({ ...ok, availability: 'x'.repeat(1001) })).toMatchObject({
			status: 400,
			data: { errors: { availability: 'Keep this under 1000 characters.' } }
		});
		expect(await rows()).toEqual([]);
	});

	it('does not file a course nobody can enrol in, or one that does not exist', async () => {
		expect(await post({ ...ok, course: 'CUSTOM' })).toMatchObject({ status: 400 });
		expect(await post({ ...ok, course: 'NOPE' })).toMatchObject({ status: 400 });
		expect((await visit()).courses.map((c: { code: string }) => c.code)).not.toContain('CUSTOM');
	});

	it('saves the request when Jira cannot be reached, to be filed later', async () => {
		const result = await post(ok);
		expect(result.enrolled).toBeTruthy();
		expect((await rows())[0].jiraSyncError).toMatch(/not configured/);
	});
});
