import { desc, eq } from 'drizzle-orm';
import type { Database } from '$lib/server/db';
import { commentsTable, type Comment } from '$lib/db/schema/comments';

/**
 * Comments on a controller's timeline: notes staff and teachers leave about
 * them, never shown to them, and sent nowhere else (not Jira, not Discord).
 *
 * Two things here are the only copies of their rule, and every page that shows
 * or takes comments goes through them:
 *
 * - `maySeeComments()`: who reads and who posts.
 * - `addComment()`: the one save.
 */

export const MAX_COMMENT_LENGTH = 2000;

/**
 * Whether this viewer reads and posts comments on this controller, for a
 * viewer who may already open the controller's page (each page decides that
 * itself). Nobody does for the controller the comments are about, whatever
 * else they may do on the page.
 */
export function maySeeComments(viewerCid: string, subjectCid: string): boolean {
	return viewerCid !== subjectCid;
}

/** The comment as it will be stored, or what to tell the writer. */
export function checkComment(raw: string): { text: string } | { error: string } {
	const text = raw.trim();
	if (text === '') return { error: 'Write a comment first.' };
	if (text.length > MAX_COMMENT_LENGTH) {
		return { error: `Keep this under ${MAX_COMMENT_LENGTH} characters.` };
	}
	return { text };
}

/** Every comment about a controller, newest first. */
export async function getComments(db: Database, cid: string): Promise<Comment[]> {
	return db
		.select()
		.from(commentsTable)
		.where(eq(commentsTable.cid, cid))
		.orderBy(desc(commentsTable.createdAt), desc(commentsTable.id));
}

/**
 * Saves a comment by `authorCid` about `cid`. The caller has already decided
 * the author may (`maySeeComments()` and the page's own access check); this
 * checks the text. Returns the saved row or the message for the field.
 */
export async function addComment(
	db: Database,
	input: { cid: string; authorCid: string; text: string; now: Date }
): Promise<{ comment: Comment } | { error: string }> {
	const checked = checkComment(input.text);
	if ('error' in checked) return checked;

	const [comment] = await db
		.insert(commentsTable)
		.values({
			id: crypto.randomUUID(),
			cid: input.cid,
			authorCid: input.authorCid,
			text: checked.text,
			createdAt: input.now
		})
		.returning();
	return { comment };
}
