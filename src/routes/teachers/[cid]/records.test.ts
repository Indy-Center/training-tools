import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { rosterMembersTable } from '$lib/db/schema/roster';
import { teachersTable, teacherQualificationsTable } from '$lib/db/schema/teachers';
import { seedGradesheet, seedStudent } from '$lib/testing/seed';
import { FACILITY_ID } from '$lib/config';
import type { Database } from '$lib/server/db';
import { testDb } from '$lib/server/test-db';
import {
	IDENTITY_ENV,
	identityBeside,
	testSession,
	usersWithInitials
} from '$lib/testing/identity';
import { fakeVatusaRecords } from '$lib/testing/vatusa';
import { Role } from '$lib/utils/permissions';
import { teacherPanelGradesheets } from '$lib/server/training-records';
import { load } from './+page.server';

/**
 * The Training records panel on `/teachers/{cid}`: the teacher's own filings,
 * naming each student. In-memory D1; identity and VATUSA faked at `fetch`.
 * Made-up people.
 */

const TEACHER = '1500701';
const OTHER = '1500702';
const ADMIN = '3500703';
const STUDENT = '1500711';
const ENV = { ...IDENTITY_ENV, VATUSA_API_KEY: 'made-up-key' };

let db: Database;

const member = (cid: string, firstName: string, lastName: string) => ({
	cid,
	firstName,
	lastName,
	rating: 5,
	ratingShort: 'C1',
	membership: 'home' as const,
	facility: FACILITY_ID,
	data: { roles: [] } as never
});

function vatusa(records: Parameters<typeof fakeVatusaRecords>[0]) {
	const ctrs = fakeVatusaRecords(records);
	const beside = identityBeside(ctrs.fetch, {
		users: usersWithInitials({ [TEACHER]: 'WQ', [OTHER]: 'ZD' })
	});
	vi.stubGlobal('fetch', beside.fetch);
	return ctrs;
}

const seeded = {
	[STUDENT]: [{ id: 1, instructor_id: Number(TEACHER) }],
	'1500799': [
		{ id: 2, instructor_id: Number(TEACHER), session_date: '2026-10-02 18:00:00' },
		{ id: 3, instructor_id: Number(OTHER) }
	]
};

beforeEach(async () => {
	db = testDb();
	vi.spyOn(console, 'error').mockImplementation(() => {});
	vi.spyOn(console, 'info').mockImplementation(() => {});
	await db.delete(teachersTable);
	await db.insert(teachersTable).values([
		{ cid: TEACHER, roles: ['MTR'], joinedAt: new Date('2026-02-01T00:00:00Z') },
		{ cid: OTHER, roles: ['INS'], joinedAt: new Date('2026-03-01T00:00:00Z') }
	]);
	await db
		.insert(rosterMembersTable)
		.values([
			member(TEACHER, 'Wren', 'Quill'),
			member(OTHER, 'Zed', 'Dorn'),
			member(STUDENT, 'Ola', 'Fern')
		]);
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

type LoadEvent = Parameters<typeof load>[0];

async function open(cid: string, session: ReturnType<typeof testSession>, env = ENV) {
	return (await load({
		locals: { db, session },
		params: { cid },
		platform: { env }
	} as unknown as LoadEvent)) as {
		records: { id: number; student: { name: string } }[] | null;
		vatusaReadable: boolean;
	};
}

describe('/teachers/{cid}: Training records', () => {
	it("shows the teacher's records to a training admin, newest first, naming the students", async () => {
		vatusa(seeded);

		const data = await open(TEACHER, testSession({ cid: ADMIN, name: 'Ada Mins' }, [Role.ADMIN]));

		expect(data.records?.map((r) => [r.id, r.student.name])).toEqual([
			[2, 'CID 1500799'],
			[1, 'Ola Fern']
		]);
	});

	it('sends the teacher who opens their own page to /teach, reading nothing from VATUSA', async () => {
		const ctrs = vatusa(seeded);

		await expect(
			open(TEACHER, testSession({ cid: TEACHER, name: 'Wren Quill' }))
		).rejects.toMatchObject({ status: 303, location: '/teach' });
		expect(ctrs.calls).toEqual([]);
	});

	it('redirects another teacher, reading nothing from VATUSA', async () => {
		const ctrs = vatusa(seeded);

		await expect(
			open(TEACHER, testSession({ cid: OTHER, name: 'Zed Dorn' }))
		).rejects.toMatchObject({ status: 303, location: '/' });
		expect(ctrs.calls).toEqual([]);
	});

	it('is unreadable and empty when VATUSA is down, and the rest of the page loads', async () => {
		vatusa(seeded).answer('facility', 'down');

		const data = await open(TEACHER, testSession({ cid: ADMIN, name: 'Ada Mins' }, [Role.ADMIN]));

		expect(data).toMatchObject({ records: [], vatusaReadable: false, teacher: { cid: TEACHER } });
	});

	it('is unreadable and empty with no key', async () => {
		vatusa(seeded);

		const data = await open(
			TEACHER,
			testSession({ cid: ADMIN, name: 'Ada Mins' }, [Role.ADMIN]),
			IDENTITY_ENV as typeof ENV
		);

		expect(data).toMatchObject({ records: [], vatusaReadable: false });
	});

	it('is an empty list when the teacher has filed none', async () => {
		vatusa({ [STUDENT]: [{ id: 3, instructor_id: Number(OTHER) }] });

		const data = await open(TEACHER, testSession({ cid: ADMIN, name: 'Ada Mins' }, [Role.ADMIN]));

		expect(data).toMatchObject({ records: [], vatusaReadable: true });
	});

	describe('with gradesheets', () => {
		type Row = { key: string; lesson: { linked: boolean; filed: boolean | null } | null };

		async function fileSheets() {
			await seedStudent(db, {
				member: null,
				request: { cid: STUDENT },
				teacher: { cid: TEACHER }
			});
			await seedGradesheet(db, {
				id: 'sheet-a',
				cid: STUDENT,
				teacherCid: TEACHER,
				startedAt: new Date('2026-11-01T15:00:00Z')
			});
			await seedGradesheet(db, {
				id: 'sheet-b',
				cid: STUDENT,
				teacherCid: TEACHER,
				vatusaRecordId: 1,
				startedAt: new Date('2026-11-02T15:00:00Z')
			});
		}

		it("lists the teacher's gradesheets with a Gradesheet link for a training admin, and the record stands once", async () => {
			vatusa(seeded);
			await fileSheets();

			const data = await open(TEACHER, testSession({ cid: ADMIN, name: 'Ada Mins' }, [Role.ADMIN]));

			const rows = data.records as unknown as Row[];
			expect(rows.map((r) => r.key)).toEqual([
				'gradesheet:sheet-b',
				'gradesheet:sheet-a',
				'record:2'
			]);
			expect(rows[0].lesson).toMatchObject({ linked: true, filed: true });
			expect(rows[1].lesson).toMatchObject({ linked: true, filed: false });
		});

		it("links the teacher's own gradesheets only where they may read them", async () => {
			vatusa(seeded);
			await fileSheets();

			// As `/teach` lists them for the teacher: this page is for training admins.
			const session = testSession({ cid: TEACHER, name: 'Wren Quill' });
			const own = await teacherPanelGradesheets(db, session, TEACHER);
			expect(own.map((sheet) => sheet.linked)).toEqual([true, true]);

			// Qualified at none of the course's levels: listed, but not linked.
			await db.delete(teacherQualificationsTable);
			const unqualified = await teacherPanelGradesheets(db, session, TEACHER);
			expect(unqualified.map((sheet) => sheet.linked)).toEqual([false, false]);
		});

		it('lists a voided one, and one of a course the request has left, with the stored result', async () => {
			vatusa(seeded);
			await fileSheets();
			await seedGradesheet(db, {
				id: 'sheet-v',
				cid: STUDENT,
				teacherCid: TEACHER,
				startedAt: new Date('2026-11-03T15:00:00Z'),
				voidedAt: new Date('2026-11-04T15:00:00Z')
			});
			await seedGradesheet(db, {
				id: 'sheet-old',
				cid: STUDENT,
				teacherCid: TEACHER,
				course: 'A-GC',
				result: 'not-passed',
				startedAt: new Date('2026-11-05T15:00:00Z')
			});

			const data = await open(TEACHER, testSession({ cid: ADMIN, name: 'Ada Mins' }, [Role.ADMIN]));

			const rows = data.records as unknown as {
				key: string;
				lesson: { voided: boolean; result: { label: string } | null } | null;
			}[];
			expect(
				rows.slice(0, 2).map((r) => [r.key, r.lesson?.voided, r.lesson?.result?.label])
			).toEqual([
				['gradesheet:sheet-old', false, 'Not passed'],
				['gradesheet:sheet-v', true, undefined]
			]);
		});

		it("lists them alone when VATUSA is down, and not another teacher's", async () => {
			vatusa(seeded).answer('facility', 'down');
			await fileSheets();
			await seedGradesheet(db, { id: 'sheet-c', cid: STUDENT, teacherCid: OTHER });

			const data = await open(TEACHER, testSession({ cid: ADMIN, name: 'Ada Mins' }, [Role.ADMIN]));

			expect(data.vatusaReadable).toBe(false);
			const rows = data.records as unknown as Row[];
			expect(rows.map((r) => r.key)).toEqual(['gradesheet:sheet-b', 'gradesheet:sheet-a']);
			expect(rows.map((r) => r.lesson!.filed)).toEqual([null, null]);
		});
	});
});
