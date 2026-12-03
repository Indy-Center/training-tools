import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database } from '$lib/server/db';
import { testDb } from '$lib/server/test-db';
import { certificationsTable } from '$lib/db/schema/certifications';
import { enrollmentsTable, type InsertEnrollment } from '$lib/db/schema/enrollments';
import { cookieJar, identityBeside, testSession } from '$lib/testing/identity';
import { routeFetch } from '$lib/testing/fetch';
import { fakeBoard, JIRA_ENV } from '$lib/testing/jira';
import { seedStudent } from '$lib/testing/seed';
import { describeNamedActions } from '$lib/testing/named-actions';
import { Role } from '$lib/utils/permissions';
import { actions, load } from './+page.server';

describeNamedActions('/admin/audit', actions, ['complete']);

describe('/admin/audit access', () => {
	const home = { status: 303, location: '/' };

	// Being able to edit certifications is not being the one who signs them off.
	const notAdmin = {
		session: { user: { cid: '1234567' }, roles: [Role.CERTIFICATIONS, Role.TEACHERS] }
	};

	it('sends anyone but a training admin home, before reading anything', async () => {
		const event = { locals: notAdmin } as unknown as Parameters<typeof load>[0];
		await expect(async () => load(event)).rejects.toMatchObject(home);
	});

	it('checks again in the action', async () => {
		const event = { locals: notAdmin } as unknown as Parameters<typeof actions.complete>[0];
		await expect(async () => actions.complete(event)).rejects.toMatchObject(home);
	});
});

const TOAST_COOKIE = 'centerline-toasts';
const APPLIED = new Date('2026-11-28T17:00:00Z');
const admin = testSession({ cid: '9990002', name: 'Rae Auditor' }, [Role.ADMIN]);

let db: Database;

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

/** Avery Quill's A-GC request, at Audit with its certification applied unless told otherwise. */
async function waiting(request: Partial<InsertEnrollment> = {}) {
	await seedStudent(db, {
		member: { cid: '1000200', firstName: 'Avery', lastName: 'Quill' },
		request: {
			id: 'req-7',
			cid: '1000200',
			course: 'A-GC',
			status: 'certification-update',
			teacher: 'ST',
			reInstructor: null,
			submittedName: 'Avery Quill',
			jiraIssueKey: 'TRK-70',
			certificationAppliedAt: APPLIED,
			...request
		}
	});
}

/** The toasts an action raised, as `<Toaster>` reads them from the cookie. */
function toasts(jar: ReturnType<typeof cookieJar>) {
	const last = jar.set.filter((cookie) => cookie.name === TOAST_COOKIE).at(-1);
	return last ? JSON.parse(last.value) : [];
}

function complete(id: string, jar = cookieJar()) {
	const data = new FormData();
	data.set('id', id);
	return {
		locals: { session: admin, db },
		request: { formData: async () => data },
		platform: { env: JIRA_ENV },
		cookies: jar.cookies
	} as unknown as Parameters<typeof actions.complete>[0];
}

describe('/admin/audit load', () => {
	it('lists each waiting request with what the student now holds', async () => {
		await waiting({ jiraIssueKey: null, reInstructor: 'EX' });
		await db.insert(certificationsTable).values([
			{ id: 'c1', cid: '1000200', code: 'S-GC', kind: 'certification', grantBasis: 'manual' },
			{ id: 'c2', cid: '1000200', code: 'A-GC', kind: 'certification', grantBasis: 'manual' },
			{ id: 'c3', cid: '1000200', code: 'T2-CTR', kind: 'endorsement', grantBasis: 'manual' },
			{ id: 'c4', cid: '1000200', code: 'S-LC', kind: 'endorsement', grantBasis: 'manual' }
		]);

		const data = await load({ locals: { session: admin, db } } as unknown as Parameters<
			typeof load
		>[0]);

		expect(data).toEqual({
			requests: [
				{
					id: 'req-7',
					cid: '1000200',
					issueKey: null,
					name: 'Avery Quill',
					course: 'A-GC',
					teacher: 'ST',
					examiner: 'EX',
					certification: 'A-GC',
					endorsements: ['S-LC', 'T2-CTR'],
					appliedAt: APPLIED,
					missing: []
				}
			]
		});
	});

	it('still lists a request at Audit when its student has a newer one open', async () => {
		await waiting({ jiraIssueKey: null });
		await db.insert(enrollmentsTable).values({
			id: 'req-8',
			cid: '1000200',
			course: 'S-LC',
			status: 'waitlist',
			submittedName: 'Avery Quill',
			createdAt: new Date('2026-11-29T12:00:00Z')
		});

		const data = await load({ locals: { session: admin, db } } as unknown as Parameters<
			typeof load
		>[0]);

		expect(data).toMatchObject({ requests: [{ id: 'req-7' }] });
		expect((data as { requests: unknown[] }).requests).toHaveLength(1);
	});

	it('names what a held card lacks, with nothing applied and nothing held', async () => {
		await waiting({
			certificationAppliedAt: null,
			certificationHold: 'training-completed,re-instructor'
		});

		const data = await load({ locals: { session: admin, db } } as unknown as Parameters<
			typeof load
		>[0]);

		expect(data).toEqual({
			requests: [
				expect.objectContaining({
					id: 'req-7',
					issueKey: 'TRK-70',
					certification: null,
					endorsements: [],
					appliedAt: null,
					missing: ['Training Completed', 'RE Instructor']
				})
			]
		});
	});
});

describe('/admin/audit ?/complete', () => {
	it('moves the card to Completed and says so in a toast', async () => {
		await waiting();
		const trk = fakeBoard({ 'TRK-70': { status: 'Audit' } });
		vi.stubGlobal('fetch', identityBeside(routeFetch(trk)).fetch);
		const jar = cookieJar();

		const result = await actions.complete(complete('req-7', jar));

		expect(result).toBeUndefined();
		expect(trk.moves()).toEqual([{ issue: 'TRK-70', id: '16', to: 'Completed' }]);
		expect(toasts(jar)).toEqual([
			expect.objectContaining({ level: 'success', message: 'Audit complete for Avery Quill.' })
		]);
	});

	it('refuses a request no longer waiting', async () => {
		await waiting({ status: 'completed' });

		expect(await actions.complete(complete('req-7'))).toMatchObject({
			status: 409,
			data: { auditError: 'That request is no longer waiting for an audit.' }
		});
	});

	it('refuses a held request, naming what the card lacks', async () => {
		await waiting({
			certificationAppliedAt: null,
			certificationHold: 'training-completed,re-completed'
		});

		expect(await actions.complete(complete('req-7'))).toMatchObject({
			status: 409,
			data: {
				auditError:
					'The certification for this request is on hold: the card is missing Training Completed, RE Completed.'
			}
		});
	});

	it('refuses before the certification is applied, pointing at Health', async () => {
		await waiting({ certificationAppliedAt: null });

		expect(await actions.complete(complete('req-7'))).toMatchObject({
			status: 409,
			data: {
				auditError:
					'The certification for this request has not been applied yet. It is retried every 10 minutes; if it stays like this, check Health.'
			}
		});
	});

	it("passes on Jira's refusal and raises no toast", async () => {
		await waiting();
		const trk = fakeBoard({ 'TRK-70': { status: 'Audit' } });
		trk.refuseMoves();
		vi.stubGlobal('fetch', identityBeside(routeFetch(trk)).fetch);
		const jar = cookieJar();

		expect(await actions.complete(complete('req-7', jar))).toMatchObject({
			status: 502,
			data: {
				auditError:
					'Jira would not accept that for TRK-70, so nothing has changed. A training admin can see why on the card.'
			}
		});
		expect(trk.moves()).toEqual([]);
		expect(toasts(jar)).toEqual([]);
	});
});
