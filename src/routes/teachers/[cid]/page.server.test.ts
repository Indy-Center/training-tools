import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { activityLogTable } from '$lib/db/schema/activity-log';
import { enrollmentsTable } from '$lib/db/schema/enrollments';
import { rosterMembersTable } from '$lib/db/schema/roster';
import { teachersTable } from '$lib/db/schema/teachers';
import { FACILITY_ID } from '$lib/config';
import type { Database } from '$lib/server/db';
import { testDb } from '$lib/server/test-db';
import {
	IDENTITY_ENV,
	cookieJar,
	fakeIdentity,
	testSession,
	usersWithInitials,
	type Reply
} from '$lib/testing/identity';
import { Role } from '$lib/utils/permissions';
import { actions, load } from './+page.server';

/**
 * `/teachers/{cid}` and a teacher's initials: read from identity, shown with
 * where to set them, and never set here. In-memory D1, identity faked at
 * `fetch`. Made-up people.
 */

const OLDER = '1000100';
const NEWER = '1000101';
const FORMER = '1000102';
const PROFILE = 'https://flyindycenter.com/profile?edit#controlling';

const admin = testSession({ cid: '3000001', name: 'Sam Admin' }, [Role.ADMIN]);

let db: Database;

const person = (cid: string, firstName: string, lastName: string) => ({
	cid,
	firstName,
	lastName,
	rating: 4,
	ratingShort: 'S3',
	membership: 'home' as const,
	facility: FACILITY_ID,
	data: { roles: [] } as never
});

beforeEach(async () => {
	db = testDb();
	vi.spyOn(console, 'error').mockImplementation(() => {});
	// Migration 0010 seeds the real teacher roster; start from ours instead.
	await db.delete(teachersTable);
	await db.insert(teachersTable).values([
		{ cid: OLDER, roles: ['MTR'], joinedAt: new Date('2026-01-01T00:00:00Z') },
		{ cid: NEWER, roles: ['MTR'], joinedAt: new Date('2026-06-01T00:00:00Z') },
		{
			cid: FORMER,
			roles: [],
			joinedAt: new Date('2025-01-01T00:00:00Z'),
			removedAt: new Date('2026-03-01T00:00:00Z')
		}
	]);
	await db
		.insert(rosterMembersTable)
		.values([
			person(OLDER, 'Jo', 'Rivera'),
			person(NEWER, 'Kit', 'Newer'),
			person(FORMER, 'Lee', 'Former')
		]);
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

function identity(users: Record<string, Reply>) {
	const fake = fakeIdentity({ users });
	vi.stubGlobal('fetch', fake.fetch);
	return fake;
}

type LoadEvent = Parameters<typeof load>[0];

async function teacherOn(cid: string, session = admin) {
	const data = (await load({
		locals: { db, session },
		params: { cid },
		platform: { env: IDENTITY_ENV }
	} as unknown as LoadEvent)) as Exclude<Awaited<ReturnType<typeof load>>, void>;
	return data.teacher;
}

describe('/teachers/{cid}: the initials shown', () => {
	it("shows identity's initials, and no notice for a teacher with a pair of their own", async () => {
		identity(usersWithInitials({ [OLDER]: 'jr', [NEWER]: 'KN' }));

		expect(await teacherOn(OLDER)).toMatchObject({ initials: 'JR', initialsNotice: null });
	});

	it("shows a former teacher's initials from identity too, with no notice", async () => {
		identity(usersWithInitials({ [OLDER]: 'JR', [FORMER]: 'LF' }));

		expect(await teacherOn(FORMER)).toMatchObject({ initials: 'LF', initialsNotice: null });
	});

	it.each([
		['has none in identity', usersWithInitials({ [OLDER]: null })],
		['has never signed in to identity', {}]
	])('says a teacher who %s has no initials, with the profile link', async (_, users) => {
		identity(users);

		expect(await teacherOn(OLDER)).toMatchObject({
			initials: null,
			initialsNotice: {
				lead: 'Has no initials yet. Choose a pair on your ',
				linkText: 'Indy Center profile',
				href: PROFILE
			}
		});
	});

	it('tells the newer holder of a shared pair who keeps it, and still shows the pair', async () => {
		identity(usersWithInitials({ [OLDER]: 'JR', [NEWER]: 'JR' }));

		const newer = await teacherOn(NEWER);
		expect(newer.initials).toBe('JR');
		expect(`${newer.initialsNotice?.lead}${newer.initialsNotice?.linkText}`).toBe(
			'Shares initials JR with Jo Rivera. Choose another pair on your Indy Center profile'
		);
		expect(newer.initialsNotice?.href).toBe(PROFILE);
		// The older teacher keeps it, and is told nothing.
		expect(await teacherOn(OLDER)).toMatchObject({ initials: 'JR', initialsNotice: null });
	});

	it('words the notice for a training admin on their own page as theirs', async () => {
		identity(usersWithInitials({ [OLDER]: 'JR', [NEWER]: 'JR' }));

		const own = await teacherOn(
			NEWER,
			testSession({ cid: NEWER, name: 'Kit Newer' }, [Role.ADMIN])
		);
		expect(own.initialsNotice?.lead).toBe(
			'Shares initials JR with Jo Rivera. Choose another pair on your '
		);
	});

	it('shows no initials, and no notice, while identity cannot be asked, and says so', async () => {
		identity({ ...usersWithInitials({ [NEWER]: 'KN' }), [OLDER]: 500 });

		expect(await teacherOn(OLDER)).toMatchObject({
			initials: null,
			initialsNotice: null,
			initialsUnread: true
		});
		// Another teacher's page says nothing either: their pair may be the failed one's.
		expect(await teacherOn(NEWER)).toMatchObject({
			initials: 'KN',
			initialsNotice: null,
			initialsUnread: true
		});
	});

	it('says nothing is unread while identity answers', async () => {
		identity(usersWithInitials({ [OLDER]: 'JR' }));

		expect((await teacherOn(OLDER)).initialsUnread).toBe(false);
	});
});

describe('/teachers/{cid}: who opens it', () => {
	it('gives a training admin the header facts and every panel', async () => {
		identity(usersWithInitials({ [OLDER]: 'JR' }));

		const data = (await load({
			locals: { db, session: admin },
			params: { cid: OLDER },
			platform: { env: IDENTITY_ENV }
		} as unknown as LoadEvent)) as Exclude<Awaited<ReturnType<typeof load>>, void>;
		expect(data).toMatchObject({ manager: true, self: false, comments: true });
		expect(data.teacher).toMatchObject({
			cid: OLDER,
			name: 'Jo Rivera',
			rating: 'S3',
			roles: ['MTR'],
			status: 'active',
			onRoster: true,
			removedAt: null
		});
	});

	it('shows the exams a teacher claimed or released on their students, and no other request event', async () => {
		identity(usersWithInitials({ [OLDER]: 'JR' }));
		const row = (id: string, event: 'exam.claimed' | 'exam.released' | 'request.placed') => ({
			id,
			cid: '1000900',
			event,
			actor: OLDER,
			detail: { note: id },
			at: new Date('2026-12-01T10:00:00Z')
		});
		await db
			.insert(activityLogTable)
			.values([
				row('claim', 'exam.claimed'),
				row('release', 'exam.released'),
				row('placing', 'request.placed'),
				{ ...row('theirs', 'exam.claimed'), actor: NEWER }
			]);

		const data = (await load({
			locals: { db, session: admin },
			params: { cid: OLDER },
			platform: { env: IDENTITY_ENV }
		} as unknown as LoadEvent)) as Exclude<Awaited<ReturnType<typeof load>>, void>;

		expect(
			(data.timeline as { kind: string; detail: string | null }[])
				.filter((e) => e.kind === 'request')
				.map((e) => e.detail)
				.sort()
		).toEqual(['claim', 'release']);
	});

	it('sends the teacher who opens their own page to /teach', async () => {
		identity(usersWithInitials({ [OLDER]: 'JR' }));

		await expect(
			load({
				locals: { db, session: testSession({ cid: OLDER, name: 'Jo Rivera' }) },
				params: { cid: OLDER },
				platform: { env: IDENTITY_ENV }
			} as unknown as LoadEvent)
		).rejects.toMatchObject({ status: 303, location: '/teach' });
	});

	it("sends another teacher home from someone else's page", async () => {
		identity(usersWithInitials({ [OLDER]: 'JR' }));

		await expect(
			load({
				locals: { db, session: testSession({ cid: NEWER, name: 'Kit Newer' }) },
				params: { cid: OLDER },
				platform: { env: IDENTITY_ENV }
			} as unknown as LoadEvent)
		).rejects.toMatchObject({ status: 303, location: '/' });
	});

	it('shows a former teacher off the roster, with when they left', async () => {
		identity(usersWithInitials({ [FORMER]: 'LF' }));

		expect(await teacherOn(FORMER)).toMatchObject({
			onRoster: false,
			removedAt: new Date('2026-03-01T00:00:00Z'),
			roles: []
		});
	});

	it("lists a student with the course's name and the request's key", async () => {
		identity(usersWithInitials({ [OLDER]: 'JR' }));
		await db.insert(enrollmentsTable).values({
			id: 'e9',
			cid: '1000009',
			course: 'S-GC',
			status: 'in-training',
			submittedName: 'Pat Pupil',
			teacher: 'JR',
			jiraIssueKey: 'TRK-98213'
		});

		const data = (await load({
			locals: { db, session: admin },
			params: { cid: OLDER },
			platform: { env: IDENTITY_ENV }
		} as unknown as LoadEvent)) as Exclude<Awaited<ReturnType<typeof load>>, void>;
		expect(data.students).toEqual([
			expect.objectContaining({
				cid: '1000009',
				name: 'Pat Pupil',
				course: 'S-GC',
				courseName: expect.any(String),
				key: 'TRK-98213',
				status: 'in-training'
			})
		]);
		expect(data.students[0].courseName).not.toBe('S-GC');
	});
});

describe('/teachers/{cid}: what each save says', () => {
	async function post(
		name: 'updateProfile' | 'updateAdmin' | 'setQualifications',
		fields: Record<string, string>,
		session = admin
	) {
		const jar = cookieJar();
		const result = await actions[name]({
			locals: { db, session },
			params: { cid: OLDER },
			platform: { env: IDENTITY_ENV },
			cookies: jar.cookies,
			request: new Request(`https://training.test/teachers/${OLDER}?/${name}`, {
				method: 'POST',
				body: new URLSearchParams(fields)
			})
		} as unknown as Parameters<(typeof actions)[typeof name]>[0]);
		return { result, toasts: jar.set.map((cookie) => decodeURIComponent(cookie.value)) };
	}

	beforeEach(() => {
		identity(usersWithInitials({ [OLDER]: 'JR' }));
	});

	it('says availability and slots were saved', async () => {
		const { result, toasts } = await post('updateProfile', {
			studentSlots: '2',
			availability: 'Evenings',
			studentMessage: ''
		});
		expect(result).toEqual({ profileSaved: true });
		expect(toasts.join()).toContain('Availability and slots saved.');
	});

	it('sends the teacher who posts their own to /teach, saving nothing', async () => {
		await expect(
			post(
				'updateProfile',
				{ studentSlots: '2', availability: 'Evenings', studentMessage: '' },
				testSession({ cid: OLDER, name: 'Jo Rivera' })
			)
		).rejects.toMatchObject({ status: 303, location: '/teach' });
	});

	it("returns the profile's errors by field, with no toast", async () => {
		const { result, toasts } = await post('updateProfile', {
			studentSlots: '99',
			availability: '',
			studentMessage: ''
		});
		expect(result).toMatchObject({
			status: 400,
			data: { profileErrors: { studentSlots: expect.any(String) } }
		});
		expect(toasts).toEqual([]);
	});

	it('names the teacher when their status changes, and says "Saved." when it does not', async () => {
		expect((await post('updateAdmin', { status: 'loa' })).toasts.join()).toContain(
			'Jo Rivera is on LOA.'
		);
		expect((await post('updateAdmin', { status: 'loa' })).toasts.join()).toContain('Saved.');
		expect((await post('updateAdmin', { status: 'active' })).toasts.join()).toContain(
			'Jo Rivera is active.'
		);
	});

	it('says qualifications were saved', async () => {
		const { result, toasts } = await post('setQualifications', {});
		expect(result).toEqual({ qualificationsSaved: true });
		expect(toasts.join()).toContain('Qualifications saved.');
	});

	it('still sends the teacher home from the status and qualification saves', async () => {
		const own = testSession({ cid: OLDER, name: 'Jo Rivera' });
		await expect(post('updateAdmin', { status: 'loa' }, own)).rejects.toMatchObject({
			status: 303
		});
		await expect(post('setQualifications', {}, own)).rejects.toMatchObject({ status: 303 });
	});
});

describe('/teachers/{cid}: a former teacher whose pair a current teacher holds', () => {
	const students = async (cid: string) => {
		const data = (await load({
			locals: { db, session: admin },
			params: { cid },
			platform: { env: IDENTITY_ENV }
		} as unknown as LoadEvent)) as Exclude<Awaited<ReturnType<typeof load>>, void>;
		return data.students.map((student: { cid: string }) => student.cid);
	};

	beforeEach(async () => {
		await db.insert(enrollmentsTable).values({
			id: 'e1',
			cid: '1000001',
			course: 'S-GC',
			status: 'in-training',
			submittedName: 'Sam Student',
			teacher: 'JR'
		});
	});

	it("lists the pair's students on the current teacher's page only, and still shows the pair", async () => {
		identity(usersWithInitials({ [OLDER]: 'JR', [FORMER]: 'JR' }));

		expect(await students(OLDER)).toEqual(['1000001']);
		expect(await students(FORMER)).toEqual([]);
		expect(await teacherOn(FORMER)).toMatchObject({ initials: 'JR', initialsNotice: null });
	});

	it('lists them on the former teacher’s page while nobody on the roster holds the pair', async () => {
		identity(usersWithInitials({ [OLDER]: 'KP', [FORMER]: 'JR' }));

		expect(await students(FORMER)).toEqual(['1000001']);
		expect(await students(OLDER)).toEqual([]);
	});
});

describe('/teachers/{cid}: initials are not set here', () => {
	it('offers no initials field', () => {
		const page = readFileSync(
			join(process.cwd(), 'src', 'routes', 'teachers', '[cid]', '+page.svelte'),
			'utf8'
		);
		expect(page).not.toMatch(/name=["']initials["']/);
	});

	it('saves the status from a POST that still carries initials, and leaves the initials alone', async () => {
		const fake = identity(usersWithInitials({ [OLDER]: 'JR' }));
		const body = new FormData();
		body.set('status', 'loa');
		body.set('initials', 'ZZ');

		const result = await actions.updateAdmin({
			locals: { db, session: admin },
			params: { cid: OLDER },
			platform: { env: IDENTITY_ENV },
			cookies: cookieJar().cookies,
			request: new Request(`https://training.test/teachers/${OLDER}?/updateAdmin`, {
				method: 'POST',
				body
			})
		} as unknown as Parameters<typeof actions.updateAdmin>[0]);

		// No message about the initials: the other field is saved.
		expect(result).toEqual({ adminSaved: true });
		const [row] = await db.select().from(teachersTable).where(eq(teachersTable.cid, OLDER));
		expect(row.status).toBe('loa');
		// Nothing went to identity but reads, and no initials change was logged.
		expect(
			fake.requests.filter(
				(request) => request.method !== 'GET' && !request.url.endsWith('/oauth/token')
			)
		).toEqual([]);
		const events = await db.select().from(activityLogTable).where(eq(activityLogTable.cid, OLDER));
		expect(events.map((event) => event.event)).toEqual(['teacher.status']);
		expect(await teacherOn(OLDER)).toMatchObject({ initials: 'JR', status: 'loa' });
	});
});
