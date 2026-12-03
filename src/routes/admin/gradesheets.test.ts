import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import type { Database } from '$lib/server/db';
import { testDb } from '$lib/server/test-db';
import { rosterMembersTable } from '$lib/db/schema/roster';
import { NOTES_LIMIT_BYTES } from '$lib/gradesheet-ctrs';
import { testSession } from '$lib/testing/identity';
import { seedGradesheet, seedStudent, STUDENT } from '$lib/testing/seed';
import { Role } from '$lib/utils/permissions';
import { load } from './+page.server';

/**
 * Health's "Gradesheets not on VATUSA" panel, as `/admin`'s load answers it,
 * on the in-memory D1. Every person and gradesheet is made up.
 */

const LESSON = new Date('2026-11-10T15:00:00Z');
const SAVED = new Date('2026-11-10T16:05:00Z');
const NOW = new Date('2026-11-10T17:05:00Z');

let db: Database;

const rows = async () =>
	(
		(await load({
			locals: { db, session: testSession({ cid: '9990001' }, [Role.ADMIN]) }
		} as unknown as Parameters<typeof load>[0])) as { gradesheets: Record<string, unknown>[] }
	).gradesheets;

beforeEach(async () => {
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(NOW);
	db = testDb();
	await seedStudent(db);
});

afterEach(() => vi.useRealTimers());

describe('/admin gradesheets not on VATUSA', () => {
	it('lists one unfiled an hour after it was saved, with what VATUSA said', async () => {
		await seedGradesheet(db, { filedAt: SAVED, vatusaMessage: 'Made-up refusal' });

		expect(await rows()).toEqual([
			{
				id: 'sheet-1',
				student: { cid: STUDENT.cid, name: 'Jo Rivera' },
				plan: 'X-GC-1',
				startedAt: LESSON,
				why: { is: 'unfiled', message: 'Made-up refusal' }
			}
		]);
	});

	it('leaves out one saved under an hour ago', async () => {
		await seedGradesheet(db, { filedAt: new Date(SAVED.getTime() + 60_000) });
		expect(await rows()).toEqual([]);
	});

	it('lists one too long for VATUSA at once, by how far it is over', async () => {
		await seedGradesheet(db, {
			filedAt: new Date(NOW.getTime() - 60_000),
			generalComments: 'é'.repeat(NOTES_LIMIT_BYTES / 2 + 1)
		});

		const [row] = await rows();
		expect(row).toMatchObject({ id: 'sheet-1', why: { is: 'too-long' } });
		expect((row.why as { by: number }).by).toBeGreaterThan(0);
	});

	it('leaves out a gradesheet once it is filed or marked as a test', async () => {
		await seedGradesheet(db, { filedAt: SAVED, vatusaRecordId: 70_123 });
		await seedGradesheet(db, { id: 'sheet-2', filedAt: SAVED, vatusaTestAt: SAVED });
		expect(await rows()).toEqual([]);
	});

	it('names a student who has left the roster from their request', async () => {
		await seedGradesheet(db, { filedAt: SAVED });
		await db.delete(rosterMembersTable).where(eq(rosterMembersTable.cid, STUDENT.cid));
		expect((await rows())[0].student).toEqual({ cid: STUDENT.cid, name: 'Jo Rivera' });
	});
});
