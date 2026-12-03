import { afterEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { enrollmentsTable } from '$lib/db/schema/enrollments';
import { gradesheetLink } from '$lib/gradesheet-ctrs';
import { testDb } from '$lib/server/test-db';
import { fakeVatusaRecords, type SeededRecord } from '$lib/testing/vatusa';
import { seedGradesheet, seedStudent, STUDENT } from '$lib/testing/seed';
import { ownTimelineSteps, type OwnEdition } from './own-request';

afterEach(() => vi.unstubAllGlobals());

const ENV = { VATUSA_API_KEY: 'made-up-key' };
const NOW = new Date('2026-11-20T18:00:00Z');

const READ = {
	unreadable: false,
	edition: {
		modules: [
			{
				lessonPlans: [
					{ id: 'plan-x-gc-1', code: 'X-GC-1', title: 'Made-up lesson X-GC-1', isExam: false }
				]
			}
		]
	}
} as unknown as OwnEdition;

/** The seeded student's open request, with VATUSA holding `records` and one gradesheet filed. */
async function timeline(records: SeededRecord[], sheet: { vatusaRecordId: number | null }) {
	const db = testDb();
	await seedStudent(db, { request: { createdAt: new Date('2026-11-01T12:00:00Z') } });
	await seedGradesheet(db, { id: 'sheet-1', ...sheet });
	vi.stubGlobal('fetch', fakeVatusaRecords({ [STUDENT.cid]: records }).fetch);
	const [request] = await db
		.select()
		.from(enrollmentsTable)
		.where(eq(enrollmentsTable.id, 'req-1'));
	const steps = await ownTimelineSteps(ENV, db, request, READ, { examiner: null, next: null }, NOW);
	return steps.filter((step) => step.key.startsWith('record:'));
}

describe('ownTimelineSteps: records no gradesheet filed', () => {
	const record: SeededRecord = {
		id: 501,
		session_date: '2026-11-10 15:00:00',
		position: 'ZID_GND',
		location: 0,
		notes: `Taught. ${gradesheetLink('sheet-1')}`
	};

	it('lists a record by its link alone once, as the gradesheet', async () => {
		expect(await timeline([record], { vatusaRecordId: null })).toEqual([]);
	});

	it('lists a record by the id the gradesheet kept once, as the gradesheet', async () => {
		expect(await timeline([{ ...record, notes: null }], { vatusaRecordId: 501 })).toEqual([]);
	});

	it('lists a record no gradesheet filed', async () => {
		const steps = await timeline([{ ...record, notes: null }], { vatusaRecordId: null });
		expect(steps.map((step) => step.key)).toEqual(['record:501']);
	});
});
