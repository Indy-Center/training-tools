import { beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import type { Database } from '$lib/server/db';
import { testDb } from '$lib/server/test-db';
import {
	teacherQualificationsTable,
	teachersTable,
	type TeacherQualification
} from '$lib/db/schema/teachers';
import { enrollmentsTable } from '$lib/db/schema/enrollments';
import { gradesheetsTable } from '$lib/db/schema/gradesheets';
import { NOTES_LIMIT_BYTES } from '$lib/gradesheet-ctrs';
import { LESSON_RESULT } from '$lib/lesson-result';
import type { LessonResult } from '$lib/passing';
import { testSession } from '$lib/testing/identity';
import { rosterMember, seedGradesheet, seedStudent, STUDENT, TEACHER } from '$lib/testing/seed';
import { rosterMembersTable } from '$lib/db/schema/roster';
import { load } from './+page.server';

/**
 * `/gradesheets/[id]` as each reader, on the in-memory D1, which is all the
 * page reads. Every person and lesson is made up.
 */

const OTHER_TEACHER = '1000002';
const OTHER_STUDENT = '1000101';
const ADMIN = '1000900';

type Loaded = {
	own: boolean;
	student: { cid: string; name: string; href: string | null };
	teacher: string;
	vatusa: { state: string; recordId?: number } | null;
	actions: { correct: string | null; void: boolean; note: string | null };
	justCorrected: boolean;
	corrected: { by: string; at: Date } | null;
	correction: { state: string; still: string[]; message?: string | null } | null;
	sheet: Record<string, unknown> & { lines: Record<string, unknown>[] };
};

let db: Database;

const loadAs = async (cid: string, roles: string[] = [], id = 'sheet-1', query = '') =>
	(await load({
		locals: { db, session: testSession({ cid }, roles) },
		params: { id },
		url: new URL(`https://training.example.com/gradesheets/${id}${query}`)
	} as unknown as Parameters<typeof load>[0])) as Loaded;

/** Another teacher on the roster, with this level on S-GC (none when null). */
async function teacher(
	cid: string,
	level: TeacherQualification['level'] | null,
	row: { removedAt?: Date; status?: 'active' | 'loa' } = {}
) {
	await db.insert(teachersTable).values({ cid, roles: ['MTR'], ...row });
	if (level) {
		await db
			.insert(teacherQualificationsTable)
			.values({ id: `qual-${cid}`, cid, code: 'S-GC', level, basis: 'manual' });
	}
}

beforeEach(async () => {
	db = testDb();
	await seedStudent(db, {
		request: { status: 'in-training', editionId: 'x-gc-v1', editionNumber: 1 }
	});
	await seedGradesheet(db, {
		outline: [{ title: 'Brief', items: [{ title: 'Runways', items: [] }] }],
		lines: [
			{
				taskId: 'plan-x-gc-1-t1',
				number: '1.1',
				name: 'Issue a made-up clearance',
				required: true,
				mark: { position: 2, number: 2, label: 'Nearly' },
				reason: 'skill',
				comment: 'Missed the made-up readback.'
			},
			{
				taskId: 'plan-x-gc-1-t2',
				number: '1.2',
				name: 'Amend a made-up clearance',
				required: false,
				mark: 'not-observed',
				reason: null,
				comment: ''
			}
		],
		scale: [
			{ position: 2, number: 2, label: 'Nearly', description: 'Close.' },
			{ position: 3, number: 3, label: 'Steady', description: 'There.' }
		],
		location: 'sweatbox',
		scenarioName: 'A quiet morning',
		difficulty: 'easy',
		position: 'XXX_GND',
		durationMinutes: 65,
		generalComments: 'A made-up lesson.',
		result: 'not-passed',
		nextLessonPlanId: 'plan-x-gc-1',
		nextPlanCode: 'X-GC-1',
		nextPlanTitle: 'Made-up lesson X-GC-1'
	});
});

describe('/gradesheets/[id]', () => {
	it('shows its student the gradesheet as filed, with nothing for staff', async () => {
		const data = await loadAs(STUDENT.cid);

		expect(data).toMatchObject({
			own: true,
			vatusa: null,
			student: { cid: STUDENT.cid, name: 'Jo Rivera', href: null },
			teacher: 'Sam Teacher'
		});
		expect(data.sheet).toEqual({
			id: 'sheet-1',
			planCode: 'X-GC-1',
			planTitle: 'Made-up lesson X-GC-1',
			editionNumber: 1,
			result: 'not-passed',
			repeat: false,
			next: { code: 'X-GC-1', title: 'Made-up lesson X-GC-1' },
			startedAt: new Date('2026-11-10T15:00:00Z'),
			durationMinutes: 65,
			location: 'sweatbox',
			position: 'XXX_GND',
			scenarioName: 'A quiet morning',
			difficulty: 'easy',
			generalComments: 'A made-up lesson.',
			outline: [{ title: 'Brief', items: [{ title: 'Runways', items: [] }] }],
			lines: [
				{
					number: '1.1',
					name: 'Issue a made-up clearance',
					required: true,
					mark: { position: 2, number: 2, label: 'Nearly' },
					reason: 'skill',
					comment: 'Missed the made-up readback.'
				},
				{
					number: '1.2',
					name: 'Amend a made-up clearance',
					required: false,
					mark: 'not-observed',
					reason: null,
					comment: ''
				}
			],
			minimumPosition: 3,
			scale: [
				{ position: 2, number: 2, label: 'Nearly', description: 'Close.' },
				{ position: 3, number: 3, label: 'Steady', description: 'There.' }
			]
		});
	});

	it('shows none of a repeat’s hidden lines, to its student or to an admin', async () => {
		await seedGradesheet(db, {
			id: 'sheet-2',
			startedAt: new Date('2026-11-11T15:00:00Z'),
			filedAt: new Date('2026-11-11T15:00:00Z'),
			lines: [
				{
					taskId: 'plan-x-gc-1-t0',
					number: '1.0',
					name: 'Read a made-up strip',
					required: true,
					mark: null,
					metBy: 'sheet-1'
				},
				{
					taskId: 'plan-x-gc-1-t1',
					number: '1.1',
					name: 'Issue a made-up clearance',
					required: true,
					mark: { position: 3, number: 3, label: 'Steady' },
					reason: null,
					comment: ''
				}
			]
		});

		for (const data of [
			await loadAs(STUDENT.cid, [], 'sheet-2'),
			await loadAs('1000900', ['training:admin'], 'sheet-2')
		]) {
			expect(data.sheet.lines.map((line) => line.number)).toEqual(['1.1']);
			expect(JSON.stringify(data)).not.toMatch(/Read a made-up strip|metBy/);
		}
	});

	it('gives no average, anywhere in what it returns', async () => {
		const data = await loadAs(TEACHER.cid);
		expect(JSON.stringify(data)).not.toMatch(/average|progress|score/i);
	});

	it('shows the teacher who filed it, with a link to the request’s page they may open', async () => {
		expect(await loadAs(TEACHER.cid)).toMatchObject({
			own: false,
			student: {
				cid: STUDENT.cid,
				name: 'Jo Rivera',
				href: `/students/${STUDENT.cid}/enrollments/TRK-1`
			}
		});
	});

	it.each(['teacher', 'evaluator'] as const)(
		'shows another teacher on the roster who is a %s on the course',
		async (level) => {
			await teacher(OTHER_TEACHER, level);
			expect(await loadAs(OTHER_TEACHER)).toMatchObject({ own: false, vatusa: null });
		}
	);

	it('shows a qualified teacher on leave, with no link to a student they can’t open', async () => {
		await teacher(OTHER_TEACHER, 'teacher', { status: 'loa' });
		expect(await loadAs(OTHER_TEACHER)).toMatchObject({
			own: false,
			student: { href: null }
		});
	});

	it('shows a training admin, as staff', async () => {
		expect(await loadAs(ADMIN, ['training:admin'])).toMatchObject({
			own: false,
			vatusa: { state: 'not-filed' },
			student: { href: `/students/${STUDENT.cid}/enrollments/TRK-1` }
		});
	});

	it.each([
		['a teacher in training on the course', 'training' as const, {}],
		['a teacher with no qualification on the course', null, {}],
		[
			'a qualified teacher who has left the roster',
			'teacher' as const,
			{ removedAt: new Date('2026-11-01T00:00:00Z') }
		]
	])('answers 404 to %s', async (_name, level, row) => {
		await teacher(OTHER_TEACHER, level, row);
		await expect(loadAs(OTHER_TEACHER)).rejects.toMatchObject({ status: 404 });
	});

	it('answers 404 to the teacher who filed it once they no longer teach the course', async () => {
		await db
			.update(teacherQualificationsTable)
			.set({ endedAt: new Date('2026-11-15T00:00:00Z') })
			.where(eq(teacherQualificationsTable.cid, TEACHER.cid));
		await expect(loadAs(TEACHER.cid)).rejects.toMatchObject({ status: 404 });
	});

	it.each([
		['another student', [] as string[]],
		['certification staff', ['training:certifications:edit']],
		['whoever manages students', ['training:students:manage']],
		['whoever manages teachers', ['training:teachers:manage']]
	])('answers 404 to %s', async (_name, roles) => {
		await db.insert(rosterMembersTable).values(rosterMember({ cid: OTHER_STUDENT }));
		await expect(loadAs(OTHER_STUDENT, roles)).rejects.toMatchObject({
			status: 404,
			body: { message: 'Not found' }
		});
	});

	it('answers 404 for a gradesheet that doesn’t exist, to an admin too', async () => {
		await expect(loadAs(ADMIN, ['training:admin'], 'sheet-none')).rejects.toMatchObject({
			status: 404,
			body: { message: 'Not found' }
		});
	});

	it('answers 401 with no session', async () => {
		await expect(
			load({ locals: { db, session: null }, params: { id: 'sheet-1' } } as unknown as Parameters<
				typeof load
			>[0])
		).rejects.toMatchObject({ status: 401 });
	});

	it('shows an incomplete gradesheet as Incomplete, with not passed’s badge', async () => {
		await db
			.update(gradesheetsTable)
			.set({ result: 'incomplete' })
			.where(eq(gradesheetsTable.id, 'sheet-1'));
		const { sheet } = await loadAs(STUDENT.cid);

		expect(sheet.result).toBe('incomplete');
		expect(LESSON_RESULT[sheet.result as LessonResult]).toEqual({
			label: 'Incomplete',
			variant: 'orange'
		});
	});

	it('says a lesson is a repeat when an earlier one was filed for its plan', async () => {
		await seedGradesheet(db, {
			id: 'sheet-2',
			startedAt: new Date('2026-11-12T15:00:00Z'),
			filedAt: new Date('2026-11-12T16:00:00Z'),
			result: 'neutral',
			nextLessonPlanId: null,
			nextPlanCode: null,
			nextPlanTitle: null
		});
		await seedGradesheet(db, {
			id: 'sheet-3',
			lessonPlanId: 'plan-x-gc-2',
			planCode: 'X-GC-2',
			startedAt: new Date('2026-11-13T15:00:00Z'),
			filedAt: new Date('2026-11-13T16:00:00Z')
		});

		expect((await loadAs(STUDENT.cid, [], 'sheet-1')).sheet.repeat).toBe(false);
		expect((await loadAs(STUDENT.cid, [], 'sheet-2')).sheet).toMatchObject({
			repeat: true,
			result: 'neutral',
			next: null
		});
		expect((await loadAs(STUDENT.cid, [], 'sheet-3')).sheet.repeat).toBe(false);
	});

	describe('where it stands with VATUSA', () => {
		const stand = async (id: string, cid = ADMIN, roles = ['training:admin']) =>
			(await loadAs(cid, roles, id)).vatusa;
		const again = (id: string, row: Parameters<typeof seedGradesheet>[1]) =>
			seedGradesheet(db, { id, ...row });

		it('tells staff it is not filed yet: an admin, and a teacher who manages students', async () => {
			expect(await stand('sheet-1')).toEqual({ state: 'not-filed' });
			expect(await stand('sheet-1', TEACHER.cid, ['training:students:manage'])).toEqual({
				state: 'not-filed'
			});
		});

		it('tells a teacher with no staff role nothing, the one who filed it included', async () => {
			await teacher(OTHER_TEACHER, 'teacher');
			await again('sheet-filed', { vatusaRecordId: 70_123 });
			for (const [cid, roles] of [
				[TEACHER.cid, []],
				[OTHER_TEACHER, []],
				[TEACHER.cid, ['training:certifications:edit', 'training:teachers:manage']]
			] as [string, string[]][]) {
				expect(await stand('sheet-1', cid, roles)).toBeNull();
				expect(await stand('sheet-filed', cid, roles)).toBeNull();
				expect(JSON.stringify(await loadAs(cid, roles, 'sheet-filed'))).not.toContain('70123');
			}
		});

		it('tells staff VATUSA’s record number once filed', async () => {
			await again('sheet-filed', { vatusaRecordId: 70_123 });
			expect(await stand('sheet-filed')).toEqual({ state: 'filed', recordId: 70_123 });
		});

		it('tells staff it was a test, never filed', async () => {
			await again('sheet-test', { vatusaTestAt: new Date('2026-11-10T16:05:00Z') });
			expect(await stand('sheet-test')).toEqual({ state: 'test' });
		});

		it('tells staff it is too long for VATUSA', async () => {
			await again('sheet-long', { generalComments: 'a'.repeat(NOTES_LIMIT_BYTES) });
			expect(await stand('sheet-long')).toEqual({ state: 'too-long' });
		});

		it('tells its student nothing, whatever it is', async () => {
			await again('sheet-filed', { vatusaRecordId: 70_123 });
			expect(await stand('sheet-1', STUDENT.cid, [])).toBeNull();
			expect(await stand('sheet-filed', STUDENT.cid, [])).toBeNull();
			expect(JSON.stringify(await loadAs(STUDENT.cid, [], 'sheet-filed'))).not.toContain('70123');
		});
	});

	describe('what the reader may do, and what staff see of a correction', () => {
		const corrected = async () => {
			await db
				.update(gradesheetsTable)
				.set({
					revision: 1,
					correctedByCid: ADMIN,
					correctedAt: new Date('2026-11-12T12:00:00Z'),
					vatusaUpdateSince: new Date('2026-11-12T12:00:00Z'),
					vatusaMessage: 'Made-up refusal',
					vatusaStill: [{ field: 'location', shows: 'live' }]
				})
				.where(eq(gradesheetsTable.id, 'sheet-1'));
		};

		it('offers Correct to its teacher and an admin, and nothing to its student', async () => {
			const href = '/gradesheets/sheet-1/correct';
			expect((await loadAs(TEACHER.cid)).actions).toEqual({
				correct: href,
				void: false,
				note: null
			});
			expect((await loadAs(ADMIN, ['training:admin'])).actions).toEqual({
				correct: href,
				void: true,
				note: null
			});
			expect((await loadAs(STUDENT.cid)).actions).toEqual({
				correct: null,
				void: false,
				note: null
			});
		});

		it('tells its teacher, but not an admin, that a later gradesheet is filed', async () => {
			await seedGradesheet(db, { id: 'sheet-2', filedAt: new Date('2026-11-11T15:00:00Z') });
			expect((await loadAs(TEACHER.cid)).actions).toEqual({
				correct: null,
				void: false,
				note: 'A later gradesheet is filed, so only a training admin can correct this one.'
			});
			expect((await loadAs(ADMIN, ['training:admin'])).actions.correct).toBe(
				'/gradesheets/sheet-1/correct'
			);
		});

		it('offers a teacher nothing on a closed request, and an admin still Correct', async () => {
			await db.update(enrollmentsTable).set({ status: 'completed' });
			expect((await loadAs(TEACHER.cid)).actions).toEqual({
				correct: null,
				void: false,
				note: null
			});
			expect((await loadAs(ADMIN, ['training:admin'])).actions.correct).not.toBeNull();
		});

		it('shows staff who corrected it, when, and where VATUSA stands, and no one else', async () => {
			await corrected();
			const staff = await loadAs(ADMIN, ['training:admin']);
			expect(staff.corrected).toEqual({
				// Not on the roster: named by CID.
				by: ADMIN,
				at: new Date('2026-11-12T12:00:00Z')
			});
			expect(staff.correction).toEqual({
				state: 'pending',
				still: ['VATUSA still shows Live network.'],
				message: 'Made-up refusal'
			});
			for (const data of [await loadAs(STUDENT.cid), await loadAs(TEACHER.cid)]) {
				expect(data.corrected).toBeNull();
				expect(data.correction).toBeNull();
				expect(JSON.stringify(data)).not.toContain('Made-up refusal');
			}
		});

		it('says it was just corrected only when sent from Correct', async () => {
			expect((await loadAs(ADMIN, ['training:admin'])).justCorrected).toBe(false);
			expect((await loadAs(ADMIN, ['training:admin'], 'sheet-1', '?corrected')).justCorrected).toBe(
				true
			);
		});
	});

	it('names a student who has left the roster from their request', async () => {
		await db.delete(rosterMembersTable).where(eq(rosterMembersTable.cid, STUDENT.cid));
		expect((await loadAs(ADMIN, ['training:admin'])).student.name).toBe('Jo Rivera');
	});
});
