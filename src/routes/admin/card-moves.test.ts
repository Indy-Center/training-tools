import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database } from '$lib/server/db';
import { testDb } from '$lib/server/test-db';
import { enrollmentsTable } from '$lib/db/schema/enrollments';
import { testSession } from '$lib/testing/identity';
import { seedGradesheet, seedStudent, STUDENT } from '$lib/testing/seed';
import { Role } from '$lib/utils/permissions';
import { load } from './+page.server';

/**
 * Health's "Card moves Jira refused" panel, as `/admin`'s load answers it,
 * on the in-memory D1. Every person, card and gradesheet is made up.
 */

const REFUSED = new Date('2026-11-10T16:05:00Z');
const NOW = new Date('2026-11-10T17:05:00Z');

let db: Database;

const rows = async () =>
	(
		(await load({
			locals: { db, session: testSession({ cid: '9990001' }, [Role.ADMIN]) }
		} as unknown as Parameters<typeof load>[0])) as { cardMoves: Record<string, unknown>[] }
	).cardMoves;

/** A gradesheet that recommended its student for the rating exam, whose move Jira refused. */
const refused = (overrides: Parameters<typeof seedGradesheet>[1] = {}) =>
	seedGradesheet(db, {
		vatusaRecordId: 70_000,
		endsCourse: 'rating-exam',
		cardRefusedAt: REFUSED,
		cardMessage: 'Made-up workflow refusal',
		...overrides
	});

beforeEach(async () => {
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(NOW);
	db = testDb();
	await seedStudent(db, { request: { status: 'in-training' } });
});

afterEach(() => vi.useRealTimers());

describe('/admin card moves Jira refused', () => {
	it('lists a move Jira has refused for an hour: student, card, where to, after which plan, since when, and Jira’s words', async () => {
		await refused();

		expect(await rows()).toEqual([
			{
				id: 'sheet-1',
				student: { cid: STUDENT.cid, name: 'Jo Rivera' },
				issueKey: 'TRK-1',
				to: 'Rating Exam',
				plan: 'X-GC-1',
				since: REFUSED,
				message: 'Made-up workflow refusal'
			}
		]);
	});

	it('leaves out one refused under an hour ago', async () => {
		await refused({ cardRefusedAt: new Date(REFUSED.getTime() + 60_000) });
		expect(await rows()).toEqual([]);
	});

	it('drops the row once an admin has moved the card, before the job settles it', async () => {
		await refused();
		await db.update(enrollmentsTable).set({ status: 'rating-exam' });
		expect(await rows()).toEqual([]);
	});

	it('leaves out one moved or a test', async () => {
		await refused({ cardMovedAt: NOW });
		await refused({ id: 'sheet-2', cardTestAt: REFUSED });
		expect(await rows()).toEqual([]);
	});
});
