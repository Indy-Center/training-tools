import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database } from '$lib/server/db';
import { testDb } from '$lib/server/test-db';
import { enrollmentsTable } from '$lib/db/schema/enrollments';
import { TEACHER_FIELD } from '$lib/server/jira/status';
import { fakeBoard, JIRA_ENV } from '$lib/testing/jira';
import { fakeLarry } from '$lib/testing/larry';
import { requestOnFile } from '$lib/testing/seed';
import { syncEnrollmentIssue, sweepEnrollmentStatuses } from './status-sync';
import { withdrawEnrollment } from './index';

// Made-up people; nothing here is a real controller.
const NOW = new Date('2026-10-22T12:00:00Z');

type Card = { status: string; teacher: string | null };

/** TRK holding these cards, with no move on offer. */
function fakeJira(cards: Record<string, Card>) {
	const trk = fakeBoard(
		Object.fromEntries(
			Object.entries(cards).map(([key, { status, teacher }]) => [
				key,
				{ status, fields: { [TEACHER_FIELD]: teacher ? { value: teacher } : null } }
			])
		),
		{ now: NOW, transitions: [] }
	);
	vi.stubGlobal('fetch', trk.fetch);
}

/** larry beside TRK's settings; `calls` is every `syncMembers()` call, refused ones too. */
function larryEnv(fail = false) {
	const larry = fakeLarry();
	if (fail) larry.refuse('syncMembers', () => true, 'larry is down');
	const env = { ...JIRA_ENV, LARRY: larry.binding } as unknown as Partial<Env>;
	return {
		env,
		get calls() {
			return larry.calls
				.filter((call) => call.method === 'syncMembers')
				.map((call) => call.request as number[]);
		}
	};
}

const request = (
	id: string,
	cid: string,
	status: 'waitlist' | 'in-training',
	teacher: string | null
) => ({
	id,
	cid,
	course: 'S-GC' as const,
	status,
	teacher,
	submittedName: 'Student',
	jiraIssueKey: `TRK-${id}`
});

describe("an enrollment's teacher or status changing tells larry", () => {
	let db: Database;

	beforeEach(async () => {
		db = testDb();
		await db
			.insert(enrollmentsTable)
			.values([
				request('1', '1000201', 'waitlist', null),
				request('2', '1000202', 'in-training', 'JR'),
				request('3', '1000203', 'in-training', 'JR')
			]);
	});

	it('in one call for every card the sweep moved or reassigned', async () => {
		fakeJira({
			'TRK-1': { status: 'In Training', teacher: 'JR' }, // assigned
			'TRK-2': { status: 'In Training', teacher: 'AB' }, // a new teacher
			'TRK-3': { status: 'In Training', teacher: 'JR' } // as it was
		});
		const larry = larryEnv();

		await sweepEnrollmentStatuses(db, larry.env, NOW);

		expect(larry.calls).toEqual([[1000201, 1000202]]);
	});

	it('when one card is read back', async () => {
		fakeJira({ 'TRK-3': { status: 'Rating Exam', teacher: 'JR' } });
		const larry = larryEnv();

		await syncEnrollmentIssue(db, larry.env, 'TRK-3');
		// Read again, unchanged: nothing to tell.
		await syncEnrollmentIssue(db, larry.env, 'TRK-3');

		expect(larry.calls).toEqual([[1000203]]);
	});

	it('when a student withdraws', async () => {
		fakeJira({});
		const larry = larryEnv();

		expect(await withdrawEnrollment(db, larry.env, '2', '1000202')).toBe('withdrawn');

		expect(larry.calls).toEqual([[1000202]]);
	});

	it('and a failed call does not fail the write', async () => {
		fakeJira({ 'TRK-1': { status: 'In Training', teacher: 'JR' } });
		const larry = larryEnv(true);

		const result = await sweepEnrollmentStatuses(db, larry.env, NOW);

		expect(result.updated).toBe(1);
		expect(larry.calls).toHaveLength(1);
		const row = await requestOnFile(db, '1');
		expect(row?.status).toBe('in-training');
	});
});
