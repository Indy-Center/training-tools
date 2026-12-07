import { drizzle as drizzleFactory } from 'drizzle-orm/d1';
import * as roster from '$lib/db/schema/roster';
import * as enrollments from '$lib/db/schema/enrollments';
import * as certifications from '$lib/db/schema/certifications';
import * as syncState from '$lib/db/schema/sync-state';
import * as teachers from '$lib/db/schema/teachers';
import * as activityLog from '$lib/db/schema/activity-log';
import * as jobHealth from '$lib/db/schema/job-health';
import * as cmsCopies from '$lib/db/schema/cms-copies';
import * as lessons from '$lib/db/schema/lessons';
import * as gradesheets from '$lib/db/schema/gradesheets';

// Every table module has to be spread in here, not just re-exported from the
// schema barrel — miss one and `db.query.<table>` silently does not exist.
const schema = {
	...roster,
	...enrollments,
	...certifications,
	...syncState,
	...teachers,
	...activityLog,
	...jobHealth,
	...cmsCopies,
	...lessons,
	...gradesheets
};

export type Database = ReturnType<typeof drizzle>;

export function drizzle(db: D1Database) {
	return drizzleFactory(db, { schema });
}
