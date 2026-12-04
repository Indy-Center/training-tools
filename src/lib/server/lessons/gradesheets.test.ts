import { beforeEach, describe, expect, it } from 'vitest';
import type { Database } from '$lib/server/db';
import { testDb } from '$lib/server/test-db';
import {
	teacherQualificationsTable,
	teachersTable,
	type TeacherQualification
} from '$lib/db/schema/teachers';
import { testSession } from '$lib/testing/identity';
import { seedGradesheet, seedStudent, STUDENT, TEACHER } from '$lib/testing/seed';
import { getGradesheet, gradesheetReader } from './gradesheets';

/** `gradesheetReader` as each person, on the in-memory D1; everyone is made up. */

const OTHER = '1000002';
const ADMIN = '1000900';
const MANAGE = ['training:students:manage'];

let db: Database;

const read = async (cid: string, roles: string[] = []) =>
	gradesheetReader(db, testSession({ cid }, roles), (await getGradesheet(db, 'sheet-1'))!);

/** A teacher on the roster with this level on this course (none when null). */
async function teacher(
	cid: string,
	level: 'training' | 'teacher' | 'evaluator' | null,
	code: TeacherQualification['code'] = 'S-GC'
) {
	await db.insert(teachersTable).values({ cid, roles: ['MTR'] });
	if (level) {
		await db
			.insert(teacherQualificationsTable)
			.values({ id: `qual-${cid}`, cid, code, level, basis: 'manual' });
	}
}

beforeEach(async () => {
	db = testDb();
	await seedStudent(db, { request: { status: 'in-training' } });
	await seedGradesheet(db);
});

describe('gradesheetReader', () => {
	it.each(['training', 'teacher', 'evaluator'] as const)(
		'lets a roster teacher at %s on the course read it, as no staff',
		async (level) => {
			await teacher(OTHER, level);
			expect(await read(OTHER)).toEqual({ own: false, staff: false });
		}
	);

	it('gives nothing to a teacher qualified on another course only, or off the roster', async () => {
		await teacher(OTHER, 'teacher', 'A-GC');
		expect(await read(OTHER)).toBeNull();
		expect(await read('1000003')).toBeNull();
	});

	it('gives nothing to a student manager who neither teaches the course nor is an admin', async () => {
		expect(await read('1000003', MANAGE)).toBeNull();
	});

	it('lets a student manager who teaches the course read it, as no staff', async () => {
		expect(await read(TEACHER.cid, MANAGE)).toEqual({ own: false, staff: false });
	});

	it('lets a training admin read it, as staff', async () => {
		expect(await read(ADMIN, ['training:admin'])).toMatchObject({ staff: true });
	});

	it('lets its student read it, as no staff', async () => {
		expect(await read(STUDENT.cid, MANAGE)).toEqual({ own: true, staff: false });
	});
});
