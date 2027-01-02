import { index, integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import type { InferSelectModel } from 'drizzle-orm';

export type AtcSessionRow = InferSelectModel<typeof atcSessionsTable>;
export type CurrencyExemption = InferSelectModel<typeof currencyExemptionsTable>;

/**
 * Finished VATSIM ATC sessions of rostered controllers, from the first
 * reported quarter on, for the currency report (`$lib/currency.ts`).
 *
 * Every session is kept, whatever the callsign: which ones count is decided
 * when the report is read, against the CMS's positions as they are then, so a
 * position added to the catalogue counts for the sessions already here.
 *
 * Keys on `cid` with no foreign key, like all our data about a controller
 * (0006): a member who leaves keeps their sessions.
 */
export const atcSessionsTable = sqliteTable(
	'atc_sessions',
	{
		cid: text('cid').notNull(),
		/** VATSIM's id for the connection. */
		connectionId: integer('connection_id').notNull(),
		callsign: text('callsign').notNull(),
		startedAt: integer('started_at', { mode: 'timestamp' }).notNull(),
		endedAt: integer('ended_at', { mode: 'timestamp' }).notNull()
	},
	(table) => [
		primaryKey({ columns: [table.cid, table.connectionId] }),
		// The report reads one quarter at a time.
		index('atc_sessions_ended_at_idx').on(table.endedAt)
	]
);

/**
 * When each controller's sessions were last read from VATSIM. No row means
 * never: the report cannot say where they stand.
 */
export const atcSessionChecksTable = sqliteTable('atc_session_checks', {
	cid: text('cid').primaryKey(),
	checkedAt: integer('checked_at', { mode: 'timestamp' }).notNull()
});

/**
 * Controllers staff have exempted from the activity requirement: a leave of
 * absence, or anything else the note says. A row is the exemption; clearing
 * it deletes the row.
 */
export const currencyExemptionsTable = sqliteTable('currency_exemptions', {
	cid: text('cid').primaryKey(),
	note: text('note').notNull(),
	/** CID of the training admin who set it. */
	setBy: text('set_by').notNull(),
	setAt: integer('set_at', { mode: 'timestamp' }).notNull()
});

/**
 * When a controller was last told about a quarter's requirement, one row per
 * controller and quarter (`2026-Q4`). `messagedAt` is set when the report's
 * Discord message reached them; `emailedAt` when a training admin marked them
 * emailed, since staff send the email themselves. Keyed on `cid` with no
 * foreign key, as everything here is.
 */
export const currencyNoticesTable = sqliteTable(
	'currency_notices',
	{
		quarter: text('quarter').notNull(),
		cid: text('cid').notNull(),
		emailedAt: integer('emailed_at', { mode: 'timestamp' }),
		messagedAt: integer('messaged_at', { mode: 'timestamp' })
	},
	(table) => [primaryKey({ columns: [table.quarter, table.cid] })]
);
