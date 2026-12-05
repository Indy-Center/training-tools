import { beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import type { Database } from '$lib/server/db';
import { testDb } from '$lib/server/test-db';
import { enrollmentsTable, type InsertEnrollment } from '$lib/db/schema/enrollments';
import { lessonDraftsTable } from '$lib/db/schema/lessons';
import { rosterMembersTable } from '$lib/db/schema/roster';
import { TEACHER_FIELD, type JiraStatusIssue } from '$lib/server/jira/status';
import { applyIssueMove } from '$lib/server/enrollments/status-sync';
import { withdrawEnrollment } from '$lib/server/enrollments';
import { closeRequestForGood } from '$lib/server/enrollments/roster-admin';
import { seedGradesheet, seedStudent, STUDENT, TEACHER } from '$lib/testing/seed';
import { gradesheetsTable, type StoredLine } from '$lib/db/schema/gradesheets';
import { deleteClosedDrafts, fileDraft, startDraft, teacherDrafts } from './drafts';
import { rejudgeRequest } from './rejudging';

/**
 * A draft goes when its request closes for good (completed, withdrawn, removed
 * and not restorable), and stays through everything else: a roster removal in
 * its restore window, Needs CATP, another teacher on the card. On the
 * in-memory D1; every person is made up.
 */

const NOW = new Date('2026-11-20T15:00:00Z');
const LEFT_HOME = new Date('2026-11-10T00:00:00Z');

let db: Database;

beforeEach(async () => {
	db = testDb();
	vi.spyOn(console, 'error').mockImplementation(() => {});
	vi.spyOn(console, 'warn').mockImplementation(() => {});
	await seedStudent(db, {
		request: { status: 'in-training', editionId: 'x-gc-v1', editionNumber: 1 }
	});
	// Another student of the same teacher, whose draft is never touched.
	await seedStudent(db, {
		member: { cid: '1000200', firstName: 'Lee', lastName: 'Other' },
		request: { id: 'req-2', jiraIssueKey: 'TRK-2', editionId: 'x-gc-v1', editionNumber: 1 }
	});
	await start('req-1');
	await start('req-2');
});

function start(enrollmentId: string, teacherCid = TEACHER.cid) {
	return startDraft(
		db,
		{
			enrollmentId,
			teacherCid,
			setup: { planId: 'plan-x-gc-1', location: 'classroom', scenarioId: null, difficulty: null },
			editionUpdatedAt: '2026-11-01T00:00:00.000Z',
			planAsStarted: null
		},
		NOW
	);
}

const draftsOf = async () =>
	(await db.select().from(lessonDraftsTable)).map((draft) => draft.enrollmentId).sort();

const setRequest = (values: Partial<InsertEnrollment>) =>
	db.update(enrollmentsTable).set(values).where(eq(enrollmentsTable.id, 'req-1'));

const card = (status: string, teacher: string | null = TEACHER.initials): JiraStatusIssue => ({
	key: 'TRK-1',
	fields: { status: { name: status }, [TEACHER_FIELD]: teacher ? { value: teacher } : null }
});

/** The student off the home roster, as a roster removal finds them. */
const leaveHome = () =>
	db
		.update(rosterMembersTable)
		.set({ leftHomeAt: LEFT_HOME })
		.where(eq(rosterMembersTable.cid, STUDENT.cid));

/** A roster removal as the job makes it: the card read back as Removed, then the window opened. */
async function rosterRemoval() {
	await leaveHome();
	await applyIssueMove(db, card('Removed'), null, NOW);
	await setRequest({
		rosterRemovedAt: NOW,
		rosterRemovedFrom: 'in-training',
		leftHomeAt: LEFT_HOME,
		restoreBy: new Date('2026-12-10T00:00:00Z')
	});
}

describe('a draft goes with its request', () => {
	it('when the card is read back as Completed', async () => {
		await applyIssueMove(db, card('Completed'), null, NOW);
		expect(await draftsOf()).toEqual(['req-2']);
	});

	it('when the student withdraws', async () => {
		expect(await withdrawEnrollment(db, undefined, 'req-1', STUDENT.cid)).toBe('withdrawn');
		expect(await draftsOf()).toEqual(['req-2']);
	});

	it('when the card is read back as Withdrawn', async () => {
		await applyIssueMove(db, card('Withdrawn'), null, NOW);
		expect(await draftsOf()).toEqual(['req-2']);
	});

	it('when staff remove a student who is on the home roster', async () => {
		await applyIssueMove(db, card('Removed'), null, NOW);
		expect(await draftsOf()).toEqual(['req-2']);
	});

	it('when an admin closes a roster removal for good', async () => {
		await rosterRemoval();
		const closed = await closeRequestForGood(db, undefined, 'req-1', { name: 'Ada Admin' }, NOW);
		expect(closed.ok).toBe(true);
		expect(await draftsOf()).toEqual(['req-2']);
	});

	it('when the restore window runs out, at the next sweep', async () => {
		await rosterRemoval();
		await setRequest({ restoreClosedAt: NOW, restoreClosedReason: 'expired' });
		expect(await deleteClosedDrafts(db)).toBe(1);
		expect(await draftsOf()).toEqual(['req-2']);
	});

	it('every draft on the request, whichever teacher started it', async () => {
		await seedStudent(db, {
			member: null,
			request: null,
			teacher: { cid: '1000002', initials: 'OT' },
			teacherMember: { firstName: 'Kim', lastName: 'Cover' }
		});
		await start('req-1', '1000002');
		await applyIssueMove(db, card('Completed'), null, NOW);
		expect(await draftsOf()).toEqual(['req-2']);
	});
});

describe('a draft stays', () => {
	it('through a roster removal in its restore window, the sweep included', async () => {
		await rosterRemoval();
		expect(await deleteClosedDrafts(db)).toBe(0);
		expect(await draftsOf()).toEqual(['req-1', 'req-2']);
	});

	it('while a roster removal is being made: read back as Removed, its window not yet opened', async () => {
		await leaveHome();
		await applyIssueMove(db, card('Removed'), null, NOW);
		expect(await deleteClosedDrafts(db)).toBe(0);
		expect(await draftsOf()).toEqual(['req-1', 'req-2']);
	});

	it('through a restore', async () => {
		await rosterRemoval();
		await applyIssueMove(db, card('In Training'), null, new Date('2026-11-21T00:00:00Z'));
		await setRequest({ rosterRemovedAt: null, restoreBy: null });
		expect(await deleteClosedDrafts(db)).toBe(0);
		expect(await draftsOf()).toEqual(['req-1', 'req-2']);
	});

	it('at Needs CATP, and with another teacher on the card', async () => {
		await applyIssueMove(db, card('Needs CATP', 'OT'), null, NOW);
		expect(await deleteClosedDrafts(db)).toBe(0);
		expect(await draftsOf()).toEqual(['req-1', 'req-2']);
	});
});

describe('teacherDrafts', () => {
	it("lists a teacher's open drafts with the code of the plan they started", async () => {
		await db
			.update(lessonDraftsTable)
			.set({
				planAsStarted: {
					plan: { code: 'X-GC-1' } as never,
					scale: null,
					defaultMinimum: null
				}
			})
			.where(eq(lessonDraftsTable.enrollmentId, 'req-1'));

		const drafts = await teacherDrafts(db, TEACHER.cid);
		expect(drafts.map(({ enrollmentId, planCode }) => ({ enrollmentId, planCode }))).toEqual(
			expect.arrayContaining([
				{ enrollmentId: 'req-1', planCode: 'X-GC-1' },
				{ enrollmentId: 'req-2', planCode: null }
			])
		);
		expect(drafts).toHaveLength(2);
		expect(await teacherDrafts(db, '1000002')).toEqual([]);
	});
});

describe('fileDraft', () => {
	const sheet = (enrollmentId: string) => ({
		enrollmentId,
		cid: STUDENT.cid,
		course: 'S-GC',
		teacherCid: TEACHER.cid,
		lessonPlanId: 'plan-x-gc-1',
		planCode: 'X-GC-1',
		planTitle: 'Made-up lesson X-GC-1',
		editionId: 'x-gc-v1',
		editionNumber: 1,
		outline: [],
		lines: [],
		minimum: null,
		scaleName: null,
		scale: [],
		location: 'classroom' as const,
		scenarioName: null,
		difficulty: null,
		position: 'ZID_GND',
		startedAt: NOW,
		durationMinutes: 60,
		generalComments: '',
		result: 'passed' as const,
		nextLessonPlanId: 'plan-x-gc-2',
		nextPlanCode: 'X-GC-2',
		nextPlanTitle: 'Made-up lesson X-GC-2',
		filedAt: NOW
	});
	const file = async (
		revision: number,
		teacherCid = TEACHER.cid,
		requestRevision = 0,
		others: {
			results?: Record<string, 'passed' | 'neutral'>;
			shown?: Record<string, StoredLine[]>;
			vatusaLive?: boolean;
		} = {}
	) => {
		const { draft } = await start('req-1');
		const result = await fileDraft(
			db,
			{
				id: draft.id,
				teacherCid,
				revision,
				gradesheet: sheet('req-1'),
				enrollment: {
					id: 'req-1',
					revision: requestRevision,
					lessonPasses: { 'plan-x-gc-1': draft.id },
					nextLessonPlanId: 'plan-x-gc-2'
				},
				results: others.results ?? {},
				shown: others.shown,
				vatusaLive: others.vatusaLive ?? false
			},
			NOW
		);
		return { id: draft.id, result };
	};
	const stored = async (id: string) => {
		const [row] = await db.select().from(gradesheetsTable).where(eq(gradesheetsTable.id, id));
		return { result: row.result, vatusaUpdateSince: row.vatusaUpdateSince };
	};

	it('writes the other lessons’ changed results with the gradesheet, and puts their VATUSA records behind', async () => {
		await seedGradesheet(db, {
			id: 'sheet-on-vatusa',
			result: 'not-passed',
			vatusaRecordId: 70_001
		});
		await seedGradesheet(db, { id: 'sheet-unfiled', result: 'not-passed' });
		await seedGradesheet(db, { id: 'sheet-same', result: 'not-passed', vatusaRecordId: 70_003 });

		const { result } = await file(0, TEACHER.cid, 0, {
			results: { 'sheet-on-vatusa': 'neutral', 'sheet-unfiled': 'neutral' },
			vatusaLive: true
		});

		expect(result).toEqual({ filed: true, saved: true });
		expect(await stored('sheet-on-vatusa')).toEqual({ result: 'neutral', vatusaUpdateSince: NOW });
		expect(await stored('sheet-unfiled')).toEqual({ result: 'neutral', vatusaUpdateSince: null });
		expect(await stored('sheet-same')).toEqual({ result: 'not-passed', vatusaUpdateSince: null });
	});

	describe('a repeat whose hidden line’s task a backdated filing leaves met nowhere', () => {
		const point = (position: number) => ({ position, number: position, label: `P${position}` });
		const task = (n: number) => ({ taskId: `t${n}`, number: `1.${n}`, name: `Made-up task ${n}` });
		const at = (day: number) => new Date(Date.UTC(2026, 10, day, 15));
		const filedLine = (n: number, position: number) => ({
			...task(n),
			required: true,
			mark: point(position),
			reason: null,
			comment: ''
		});
		const hiddenLine = { ...task(2), required: true as const, mark: null, metBy: 'sheet-first' };

		beforeEach(async () => {
			await seedGradesheet(db, {
				id: 'sheet-first',
				lines: [filedLine(1, 3), filedLine(2, 3)],
				startedAt: at(1),
				filedAt: at(1)
			});
			await seedGradesheet(db, {
				id: 'sheet-repeat',
				lines: [filedLine(1, 3), hiddenLine],
				vatusaRecordId: 70_002,
				startedAt: at(3),
				filedAt: at(3)
			});
		});

		it('is shown by the re-judging: the line becomes not observed in its place', async () => {
			// Started between the two, task 2 below the minimum.
			const between = {
				id: 'sheet-between',
				planId: 'plan-x-gc-1',
				startedAt: at(2),
				minimumPosition: 3,
				lines: [
					{ taskId: 't1', required: true, mark: point(3) },
					{ taskId: 't2', required: true, mark: point(1) }
				]
			};
			const request = (await db.select().from(enrollmentsTable))[0];
			const judged = await rejudgeRequest(db, request, { filed: between });
			// The first lesson passed the plan, so the repeat that falls short is neutral.
			expect(judged.changed).toEqual({ 'sheet-repeat': 'neutral' });
			expect(judged.shown).toEqual({
				'sheet-repeat': [
					filedLine(1, 3),
					{ ...task(2), required: true, mark: 'not-observed', reason: null, comment: '' }
				]
			});
		});

		it('writes the lines shown with the gradesheet and puts the VATUSA record behind', async () => {
			const lines = [filedLine(1, 3), { ...filedLine(2, 3), mark: 'not-observed' as const }];
			await file(0, TEACHER.cid, 0, { shown: { 'sheet-repeat': lines }, vatusaLive: true });

			const [row] = await db
				.select()
				.from(gradesheetsTable)
				.where(eq(gradesheetsTable.id, 'sheet-repeat'));
			expect(row).toMatchObject({ lines, result: 'passed', vatusaUpdateSince: NOW });
		});
	});

	it('marks no VATUSA record in test mode', async () => {
		await seedGradesheet(db, {
			id: 'sheet-on-vatusa',
			result: 'not-passed',
			vatusaRecordId: 70_001
		});
		await file(0, TEACHER.cid, 0, { results: { 'sheet-on-vatusa': 'neutral' } });
		expect(await stored('sheet-on-vatusa')).toEqual({ result: 'neutral', vatusaUpdateSince: null });
	});

	it('writes no other lesson’s result when the filing is refused', async () => {
		await seedGradesheet(db, {
			id: 'sheet-on-vatusa',
			result: 'not-passed',
			vatusaRecordId: 70_001
		});
		const results = { 'sheet-on-vatusa': 'neutral' } as const;
		await db.update(enrollmentsTable).set({ revision: 1 }).where(eq(enrollmentsTable.id, 'req-1'));

		// The request moved on since it was read; then a draft saved since.
		expect((await file(0, TEACHER.cid, 0, { results, vatusaLive: true })).result).toEqual({
			filed: false,
			stale: true
		});
		expect((await file(3, TEACHER.cid, 1, { results, vatusaLive: true })).result).toEqual({
			filed: false,
			stale: true
		});

		expect(await stored('sheet-on-vatusa')).toEqual({
			result: 'not-passed',
			vatusaUpdateSince: null
		});
	});
	const kept = async () => {
		const [row] = await db.select().from(enrollmentsTable).where(eq(enrollmentsTable.id, 'req-1'));
		return { lessonPasses: row.lessonPasses, nextLessonPlanId: row.nextLessonPlanId };
	};
	const sheets = async () => (await db.select().from(gradesheetsTable)).map((row) => row.id);

	it('saves the gradesheet under the draft’s id, keeps passes and next, and deletes only that draft', async () => {
		const { id, result } = await file(0);

		expect(result).toEqual({ filed: true, saved: true });
		expect(await sheets()).toEqual([id]);
		expect(await kept()).toEqual({
			lessonPasses: { 'plan-x-gc-1': id },
			nextLessonPlanId: 'plan-x-gc-2'
		});
		expect(await draftsOf()).toEqual(['req-2']);
	});

	it('refuses a stale revision and writes nothing', async () => {
		const { result } = await file(3);

		expect(result).toEqual({ filed: false, stale: true });
		expect(await sheets()).toEqual([]);
		expect(await kept()).toEqual({ lessonPasses: null, nextLessonPlanId: null });
		expect(await draftsOf()).toEqual(['req-1', 'req-2']);
	});

	it('moves the request’s revision on, and refuses a filing that read it before another write to it', async () => {
		const first = await file(0);
		expect(first.result).toEqual({ filed: true, saved: true });
		const [after] = await db
			.select()
			.from(enrollmentsTable)
			.where(eq(enrollmentsTable.id, 'req-1'));
		expect(after.revision).toBe(1);

		// A second teacher's filing for the same student, read at revision 0.
		const second = await file(0);

		expect(second.result).toEqual({ filed: false, stale: true });
		expect(await sheets()).toEqual([first.id]);
		// Their draft is still there to be filed again, and the first pass stands.
		expect(await draftsOf()).toContain('req-1');
		expect(await kept()).toEqual({
			lessonPasses: { 'plan-x-gc-1': first.id },
			nextLessonPlanId: 'plan-x-gc-2'
		});
	});

	it('refuses a filing made after a void changed the request, so the voided pass is not written back', async () => {
		await db
			.update(enrollmentsTable)
			.set({ lessonPasses: { 'plan-x-gc-1': 'old-sheet' } })
			.where(eq(enrollmentsTable.id, 'req-1'));
		// The void took the pass away and moved the request on, after Finish read it.
		await db
			.update(enrollmentsTable)
			.set({ lessonPasses: {}, revision: 1 })
			.where(eq(enrollmentsTable.id, 'req-1'));

		const { result } = await file(0, TEACHER.cid, 0);

		expect(result).toEqual({ filed: false, stale: true });
		expect(await sheets()).toEqual([]);
		expect((await kept()).lessonPasses).toEqual({});
	});

	it('files nothing for a teacher whose draft it is not', async () => {
		const { result } = await file(0, '1000002');

		expect(result).toEqual({ filed: false, stale: false });
		expect(await sheets()).toEqual([]);
		expect(await draftsOf()).toEqual(['req-1', 'req-2']);
	});

	it('is filed once when filed twice', async () => {
		const { id } = await file(0);
		const again = await fileDraft(
			db,
			{
				id,
				teacherCid: TEACHER.cid,
				revision: 0,
				gradesheet: { ...sheet('req-1'), position: 'ZID_TWR' },
				enrollment: { id: 'req-1', revision: 0, lessonPasses: {}, nextLessonPlanId: null },
				results: {},
				vatusaLive: false
			},
			NOW
		);

		// Filed, but not saved by this call: what is done once was done by the first.
		expect(again).toEqual({ filed: true, saved: false });
		expect(await db.select().from(gradesheetsTable)).toMatchObject([{ id, position: 'ZID_GND' }]);
		expect(await kept()).toMatchObject({ nextLessonPlanId: 'plan-x-gc-2' });
	});
});
