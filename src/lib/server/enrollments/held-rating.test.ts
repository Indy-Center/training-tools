import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import type { Database } from '$lib/server/db';
import { testDb } from '$lib/server/test-db';
import { certificationsTable } from '$lib/db/schema/certifications';
import { enrollmentsTable } from '$lib/db/schema/enrollments';
import { rosterMembersTable } from '$lib/db/schema/roster';
import { JIRA_FIELDS } from '$lib/server/jira/fields';
import { routeFetch } from '$lib/testing/fetch';
import { fakeBoard, JIRA_ENV } from '$lib/testing/jira';
import { rosterMember } from '$lib/testing/seed';
import { applyCertificationUpdate, completeTraining } from './completion';

/**
 * The steps that read the rating a student holds (`heldRating()`). The
 * certification pass, on a request at Certification Update whose card has
 * `Training Completed` and no RE field: what a student who already held the
 * rating leaves behind, having sat no exam. And the end of training itself,
 * asked for a rating exam the student has no need of. The people are made up.
 */

const ENV = JIRA_ENV as unknown as Partial<Env>;
const CID = '1000100';
const NOW = new Date('2026-11-20T15:00:00Z');

let db: Database;
let trk: ReturnType<typeof fakeBoard>;

beforeEach(async () => {
	db = testDb();
	vi.spyOn(console, 'error').mockImplementation(() => {});
	vi.spyOn(console, 'log').mockImplementation(() => {});
	await db.insert(enrollmentsTable).values({
		id: 'req-1',
		cid: CID,
		course: 'S-GC',
		status: 'certification-update',
		teacher: 'ST',
		submittedName: 'Jo Rivera',
		jiraIssueKey: 'TRK-1'
	});
	trk = fakeBoard({
		'TRK-1': { status: 'Audit', fields: { [JIRA_FIELDS.trainingCompleted]: '2026-11-19' } }
	});
	vi.stubGlobal('fetch', routeFetch(trk));
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

const request = async () =>
	(await db.query.enrollmentsTable.findFirst({ where: eq(enrollmentsTable.id, 'req-1') }))!;
const certifications = async () =>
	(await db.select().from(certificationsTable).where(eq(certificationsTable.cid, CID))).map(
		(row) => row.code
	);

describe('the certification pass, with no RE field on the card', () => {
	it('certifies a student who already holds the rating, with no hold', async () => {
		await db
			.insert(rosterMembersTable)
			.values(rosterMember({ cid: CID, rating: 2, ratingShort: 'S1' }));

		const applied = await applyCertificationUpdate(db, ENV, await request(), NOW);

		expect(applied).toMatchObject({
			change: { action: 'set-certification', code: 'S-GC' },
			stamped: true,
			missing: []
		});
		expect(await certifications()).toEqual(['S-GC']);
		expect(await request()).toMatchObject({ certificationAppliedAt: NOW, certificationHold: null });
	});

	it('holds a student below the rating, as before', async () => {
		await db
			.insert(rosterMembersTable)
			.values(rosterMember({ cid: CID, rating: 1, ratingShort: 'OBS' }));

		const applied = await applyCertificationUpdate(db, ENV, await request(), NOW);

		expect(applied).toMatchObject({ change: null, missing: ['re-instructor', 're-completed'] });
		expect(await certifications()).toEqual([]);
		expect(await request()).toMatchObject({
			certificationAppliedAt: null,
			certificationHold: 're-instructor,re-completed'
		});
	});

	it('holds a student who is not on the active roster', async () => {
		const applied = await applyCertificationUpdate(db, ENV, await request(), NOW);

		expect(applied.missing).toEqual(['re-instructor', 're-completed']);
		expect(await certifications()).toEqual([]);
	});
});

describe('ending training with a rating exam asked for', () => {
	const BY = { kind: 'ctrs-record', name: "VATUSA's CTRS records" } as const;
	const ask = async () => {
		await db.update(enrollmentsTable).set({ status: 'in-training' });
		return completeTraining(db, ENV, await request(), BY, {
			to: 'rating-exam',
			on: '2026-11-19',
			now: NOW
		});
	};

	it('refuses it for a student who already holds the rating, and leaves the card alone', async () => {
		await db
			.insert(rosterMembersTable)
			.values(rosterMember({ cid: CID, rating: 4, ratingShort: 'S3' }));

		expect(await ask()).toMatchObject({
			ok: false,
			message: 'They already hold the rating this course examines for, so there is no rating exam.'
		});
		expect(trk.calls).toEqual([]);
	});

	it('still asks Custom Training’s teacher to choose, whatever the student holds', async () => {
		await db
			.insert(rosterMembersTable)
			.values(rosterMember({ cid: CID, rating: 4, ratingShort: 'S3' }));
		await db.update(enrollmentsTable).set({ status: 'in-training', course: 'CUSTOM' });

		const result = await completeTraining(db, ENV, await request(), BY, {
			on: '2026-11-19',
			now: NOW
		});

		expect(result).toMatchObject({
			ok: false,
			message: 'Choose whether this training ends in a rating exam.'
		});
	});
});
