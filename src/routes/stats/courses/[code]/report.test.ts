import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database } from '$lib/server/db';
import { testDb } from '$lib/server/test-db';
import type { GradesheetLine } from '$lib/db/schema/gradesheets';
import { CMS_ENV, fakeCms, fakeEdition } from '$lib/testing/cms';
import { routeFetch } from '$lib/testing/fetch';
import { enrollmentsTable } from '$lib/db/schema/enrollments';
import { testSession } from '$lib/testing/identity';
import { seedGradesheet } from '$lib/testing/seed';
import { Role } from '$lib/utils/permissions';
import { load } from './+page.server';

/**
 * `/stats/courses/[code]`'s report: averages, reasons and times over one
 * edition's gradesheets, picked from the editions with gradesheets and the
 * current one. The rules themselves are `$lib/course-report`'s.
 */

const NOON = new Date('2026-11-20T12:00:00Z');
const admin = testSession({ cid: '9870021', name: 'Mo Ferris' }, [Role.ADMIN]);

let db: Database;

beforeEach(() => {
	db = testDb();
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(NOON);
	vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

const editionOf = (number: number) =>
	fakeEdition({ course: { code: 'A-GC' }, version: { number } });

function cmsWith(editions = [editionOf(1)]) {
	const cms = fakeCms({ editions });
	vi.stubGlobal('fetch', routeFetch(cms));
	return cms;
}

function open(edition?: string) {
	const url = new URL('https://training.test/stats/courses/A-GC');
	if (edition) url.searchParams.set('edition', edition);
	return load({
		locals: { session: admin, db },
		params: { code: 'A-GC' },
		platform: { env: CMS_ENV },
		url
	} as unknown as Parameters<typeof load>[0]) as Promise<any>;
}

/** A-GC-1's first task, graded at this place, with a reason below the minimum (the third). */
function graded(position: number): GradesheetLine[] {
	return [
		{
			taskId: 'plan-a-gc-1-t1',
			number: '1.1',
			name: 'Issue a made-up clearance',
			required: true,
			mark: { position, number: position, label: `P${position}` },
			reason: position < 3 ? 'skill' : null,
			comment: position < 3 ? 'Missed the hold short.' : ''
		}
	];
}

let sheets = 0;
/** An A-GC-1 lesson on edition 1, for its own request. */
function lesson(position: number, overrides: Parameters<typeof seedGradesheet>[1] = {}) {
	sheets += 1;
	return seedGradesheet(db, {
		id: `sheet-${sheets}`,
		enrollmentId: `req-${sheets}`,
		cid: `10002${String(sheets).padStart(2, '0')}`,
		course: 'A-GC',
		lessonPlanId: 'plan-a-gc-1',
		planCode: 'A-GC-1',
		planTitle: 'Made-up lesson A-GC-1',
		editionId: 'a-gc-v1',
		lines: graded(position),
		durationMinutes: 45,
		...overrides
	});
}

describe('/stats/courses/[code] report', () => {
	it('reports the current edition, leaving out voided gradesheets and tests', async () => {
		cmsWith();
		await lesson(2);
		await lesson(4);
		await lesson(1, { voidedAt: NOON, voidedByCid: '9870021', voidReason: 'Filed twice.' });
		await lesson(1, { vatusaTestAt: NOON });

		const data = await open();

		expect(data.editions).toEqual([{ id: 'a-gc-v1', label: 'Edition 1 (current)' }]);
		expect(data.chosen).toBe('a-gc-v1');
		expect(data.report.lessons).toBe(2);
		expect(data.report.averages.summary).toEqual({ first: 3, latest: 3, grades: 2, below: 1 });
		expect(data.report.averages.children.map((r: { label: string }) => r.label)).toEqual([
			'Made-up basics'
		]);
		expect(data.report.reasons[0]).toMatchObject({ label: 'A-GC', all: 1 });
		expect(data.report.times[0]).toEqual({
			label: 'A-GC',
			depth: 0,
			planned: 120,
			first: null,
			total: null,
			students: 0
		});
		expect(data.report.times).toContainEqual({
			label: 'A-GC-1 Made-up lesson A-GC-1',
			depth: 2,
			planned: 60,
			first: 45,
			total: 45,
			students: 2
		});
	});

	it('counts a student whose pass was kept as having passed, as their request does', async () => {
		cmsWith();
		await db.insert(enrollmentsTable).values({
			id: 'req-kept',
			cid: '1000999',
			course: 'A-GC',
			status: 'in-training',
			submittedName: 'Jo Rivera',
			jiraIssueKey: 'TRK-900',
			lessonPasses: { 'plan-a-gc-1': 'kept-1', 'plan-a-gc-2': 'kept-3' }
		});
		const own = { enrollmentId: 'req-kept', cid: '1000999' };
		// The lesson that earned the pass reads Incomplete now; a later repeat is Neutral.
		await lesson(2, {
			...own,
			id: 'kept-1',
			result: 'incomplete',
			startedAt: new Date('2026-11-10T15:00:00Z')
		});
		await lesson(1, {
			...own,
			id: 'kept-2',
			result: 'neutral',
			startedAt: new Date('2026-11-11T15:00:00Z')
		});
		await lesson(3, {
			...own,
			id: 'kept-3',
			lessonPlanId: 'plan-a-gc-2',
			planCode: 'A-GC-2',
			planTitle: 'Made-up lesson A-GC-2',
			startedAt: new Date('2026-11-12T15:00:00Z')
		});

		const data = await open();

		expect(data.report.times[0]).toMatchObject({ label: 'A-GC', students: 1 });
	});

	it('offers an older edition with gradesheets beside the current one, and reports it when asked', async () => {
		cmsWith([editionOf(1), editionOf(2)]);
		await lesson(2);

		const current = await open();
		expect(current.editions).toEqual([
			{ id: 'a-gc-v2', label: 'Edition 2 (current)' },
			{ id: 'a-gc-v1', label: 'Edition 1' }
		]);
		expect(current.chosen).toBe('a-gc-v2');
		expect(current.report).toBeNull();

		const older = await open('a-gc-v1');
		expect(older.chosen).toBe('a-gc-v1');
		expect(older.report.averages.summary).toEqual({ first: 2, latest: 2, grades: 1, below: 1 });
	});

	it('reports the current edition when asked for one it doesn’t offer', async () => {
		cmsWith();
		await lesson(4);

		expect(await open('a-gc-v9')).toMatchObject({ chosen: 'a-gc-v1', report: { lessons: 1 } });
	});

	it('has no report for a course with no gradesheets', async () => {
		cmsWith();

		expect(await open()).toMatchObject({ chosen: 'a-gc-v1', report: null });
	});

	it('shows no report, only that it can’t be read, while the CMS is down with no copy', async () => {
		cmsWith().fail('down');
		await lesson(3);

		const data = await open();

		expect(data.editions).toEqual([{ id: 'a-gc-v1', label: 'Edition 1' }]);
		expect(data).toMatchObject({ chosen: 'a-gc-v1', report: null, unreadable: true });
	});

	it('reports from the kept copy while the CMS is down', async () => {
		const cms = cmsWith();
		await lesson(3);
		await open();
		cms.fail('down');

		const data = await open();

		expect(data).toMatchObject({ unreadable: false, report: { lessons: 1 } });
	});

	it('says nothing can’t be read for a course with no gradesheets while the CMS is down', async () => {
		cmsWith().fail('down');

		expect(await open()).toMatchObject({ report: null, unreadable: false });
	});
});
