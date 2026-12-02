import { sql } from 'drizzle-orm';
import { index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import type { InferInsertModel, InferSelectModel } from 'drizzle-orm';

export type Comment = InferSelectModel<typeof commentsTable>;
export type InsertComment = InferInsertModel<typeof commentsTable>;

/**
 * A note staff or a teacher left about a controller, shown on their timeline.
 * Never shown to the controller it is about, and not sent to Jira or Discord.
 *
 * Append-only: nothing edits or deletes a row. Keyed on CIDs with no foreign
 * key, like all our training data (0006).
 */
export const commentsTable = sqliteTable(
	'comments',
	{
		id: text('id').primaryKey(),
		/** The controller the comment is about, and whose timeline it is on. */
		cid: text('cid').notNull(),
		/** Whoever wrote it. */
		authorCid: text('author_cid').notNull(),
		/** Plain text, trimmed, up to `MAX_COMMENT_LENGTH` characters. */
		text: text('text').notNull(),
		createdAt: integer('created_at', { mode: 'timestamp' })
			.notNull()
			.default(sql`(unixepoch())`)
	},
	(table) => [index('comments_cid_created_at_idx').on(table.cid, table.createdAt)]
);
