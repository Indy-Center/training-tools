import { inArray } from 'drizzle-orm';
import type { Database } from '$lib/server/db';
import { activityLogTable } from '$lib/db/schema/activity-log';
import { REQUEST_EVENTS } from '$lib/activity';

/** The request events in the activity log: what the request's actions wrote, none of the seeded roster rows. */
export const loggedRequestEvents = (db: Database) =>
	db
		.select()
		.from(activityLogTable)
		.where(inArray(activityLogTable.event, [...REQUEST_EVENTS]));
