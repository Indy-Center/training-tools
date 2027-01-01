import { describe, expect, it } from 'vitest';
import { activityLogTable } from '$lib/db/schema/activity-log';
import { testDb } from './test-db';
import {
	MAX_COMMENT_LENGTH,
	addComment,
	checkComment,
	getComments,
	maySeeComments
} from './comments';
import { getTimeline } from './timeline';

const SUBJECT = '1000100';
const AUTHOR = '1000001';
const NOW = new Date('2026-06-01T00:00:00Z');

describe('maySeeComments', () => {
	it('is for everyone but the controller the comments are about', () => {
		expect(maySeeComments(AUTHOR, SUBJECT)).toBe(true);
		expect(maySeeComments(SUBJECT, SUBJECT)).toBe(false);
	});
});

describe('checkComment', () => {
	it('trims, and refuses empty and too long', () => {
		expect(checkComment('  Good first lesson.\n')).toEqual({ text: 'Good first lesson.' });
		expect(checkComment(' \n\t ')).toEqual({ error: 'Write a comment first.' });
		expect(checkComment('a'.repeat(MAX_COMMENT_LENGTH))).toEqual({
			text: 'a'.repeat(MAX_COMMENT_LENGTH)
		});
		expect(checkComment('a'.repeat(MAX_COMMENT_LENGTH + 1))).toEqual({
			error: 'Keep this under 2000 characters.'
		});
		// Trimming comes first: padding does not count against the limit.
		expect(checkComment(` ${'a'.repeat(MAX_COMMENT_LENGTH)} `)).toMatchObject({
			text: expect.any(String)
		});
	});
});

describe('addComment and the timeline', () => {
	it('stores a trimmed comment, newest first, among the other entries by time', async () => {
		const db = testDb();
		await db.insert(activityLogTable).values({
			id: 'a1',
			cid: SUBJECT,
			event: 'roster.joined',
			at: new Date('2026-03-01T00:00:00Z')
		});
		await addComment(db, {
			cid: SUBJECT,
			authorCid: AUTHOR,
			text: ' First\nline two ',
			now: new Date('2026-02-01T00:00:00Z')
		});
		await addComment(db, {
			cid: SUBJECT,
			authorCid: AUTHOR,
			text: 'Second',
			now: new Date('2026-04-01T00:00:00Z')
		});
		await addComment(db, {
			cid: '1000200',
			authorCid: AUTHOR,
			text: 'About someone else',
			now: new Date('2026-05-01T00:00:00Z')
		});

		const timeline = await getTimeline(db, SUBJECT, { comments: true });
		expect(timeline.map((entry) => [entry.kind, entry.detail ?? entry.title])).toEqual([
			['comment', 'Second'],
			['roster', 'Joined the ZID roster'],
			['comment', 'First\nline two']
		]);
		expect(timeline[0]).toMatchObject({ actor: AUTHOR, title: 'commented' });
		expect((await getComments(db, SUBJECT)).map((row) => row.authorCid)).toEqual([AUTHOR, AUTHOR]);
	});

	it('leaves comments out of a timeline unless asked', async () => {
		const db = testDb();
		await addComment(db, { cid: SUBJECT, authorCid: AUTHOR, text: 'Private', now: NOW });

		expect(await getTimeline(db, SUBJECT)).toEqual([]);
		expect(await getTimeline(db, SUBJECT, { comments: true })).toHaveLength(1);
	});

	it('saves nothing for an empty or too-long text', async () => {
		const db = testDb();
		const now = NOW;
		expect(await addComment(db, { cid: SUBJECT, authorCid: AUTHOR, text: '  ', now })).toEqual({
			error: 'Write a comment first.'
		});
		expect(
			await addComment(db, {
				cid: SUBJECT,
				authorCid: AUTHOR,
				text: 'a'.repeat(MAX_COMMENT_LENGTH + 1),
				now
			})
		).toEqual({ error: 'Keep this under 2000 characters.' });
		expect(await getComments(db, SUBJECT)).toEqual([]);
	});
});
