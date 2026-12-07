import type { Database } from '$lib/server/db';
import { activityLogTable } from '$lib/db/schema/activity-log';
import type { ActivityDetail, ActivityEvent } from '$lib/activity';

/**
 * Writes to `activity_log`. Append-only: nothing here updates or deletes.
 *
 * Temporary home — see `$lib/activity.ts`. When the central log on identity
 * exists, this is the module to point at it.
 */

export type ActivityInput = {
	cid: string;
	event: ActivityEvent;
	detail?: ActivityDetail | null;
	/** CID of whoever did it; null or absent for the cron. */
	actor?: string | null;
	at?: Date;
};

/**
 * The insert for one entry, unexecuted, so a caller can put it in the same
 * `db.batch` as the change it describes — the change and its record land
 * together or not at all.
 */
export function activityInsert(db: Database, input: ActivityInput) {
	return db.insert(activityLogTable).values({
		id: crypto.randomUUID(),
		cid: input.cid,
		event: input.event,
		detail: input.detail ?? null,
		actor: input.actor ?? null,
		at: input.at ?? new Date()
	});
}

/**
 * Log one action on a training request, on the student's CID, under whoever
 * took it. One short call for every such action. A log that can't be written
 * is reported, never thrown: the action it describes has already happened.
 */
export async function logRequestEvent(
	db: Database,
	input: {
		cid: string;
		event: ActivityEvent;
		actor: string;
		note: string;
		reason?: string;
		at?: Date;
	}
): Promise<void> {
	const detail: ActivityDetail = { note: input.note };
	if (input.reason) detail.reason = input.reason;
	try {
		await activityInsert(db, {
			cid: input.cid,
			event: input.event,
			actor: input.actor,
			detail,
			at: input.at
		});
	} catch (err) {
		console.error(`[training-tools] could not log ${input.event} for ${input.cid}`, err);
	}
}

/**
 * Who is acting through a database handle. `locals.db` is made for each
 * request, so `handle` names the signed-in member on it once, for a request
 * that changes something (never a GET), and every audit line written while it
 * is served is theirs with nothing passed down. A handle nobody was named on
 * (the cron's, Jira's webhook's) has no actor: the card was changed in Jira,
 * or a job ran.
 */
const acting = new WeakMap<object, string>();

/** Name the member acting through `db`: `handle`'s, once a request. */
export function actingAs(db: Database, cid: string): void {
	acting.set(db, cid);
}

/** The member acting through `db`; null for a job or the webhook. */
export function actorOf(db: Database): string | null {
	return acting.get(db) ?? null;
}

/**
 * Log something that happened on a request, for audit: on the student's CID,
 * tagged with the request's course, under whoever is acting (`actorOf()`).
 * Never throws, as `logRequestEvent()`.
 */
export async function logOnRequest(
	db: Database,
	request: { cid: string; course: string },
	event: ActivityEvent,
	more: Omit<ActivityDetail, 'course'> & { at?: Date } = {}
): Promise<void> {
	const { at, ...detail } = more;
	try {
		await activityInsert(db, {
			cid: request.cid,
			event,
			actor: actorOf(db),
			detail: { ...detail, course: request.course },
			at
		});
	} catch (err) {
		console.error(`[training-tools] could not log ${event} for ${request.cid}`, err);
	}
}

/** One statement of any kind that `db.batch` accepts. */
export type BatchStatement = Parameters<Database['batch']>[0][number];

/** Statements per `db.batch`, the same chunk the roster sync uses. */
const CHUNK_SIZE = 25;

/**
 * Run statements in order, in chunks. Each chunk is atomic in D1; chunks are
 * not atomic with each other, so callers keep anything that must land together
 * inside one chunk (see `runGroups`).
 */
export async function runInBatches(db: Database, statements: BatchStatement[]): Promise<void> {
	for (let i = 0; i < statements.length; i += CHUNK_SIZE) {
		const chunk = statements.slice(i, i + CHUNK_SIZE);
		await db.batch(chunk as unknown as Parameters<Database['batch']>[0]);
	}
}

/**
 * Run groups of statements, each group atomically. Groups are packed into
 * batches without ever splitting one across two.
 */
export async function runGroups(db: Database, groups: BatchStatement[][]): Promise<void> {
	let chunk: BatchStatement[] = [];

	for (const group of groups) {
		if (group.length === 0) continue;
		if (chunk.length > 0 && chunk.length + group.length > CHUNK_SIZE) {
			await db.batch(chunk as unknown as Parameters<Database['batch']>[0]);
			chunk = [];
		}
		chunk.push(...group);
	}

	if (chunk.length > 0) await db.batch(chunk as unknown as Parameters<Database['batch']>[0]);
}
