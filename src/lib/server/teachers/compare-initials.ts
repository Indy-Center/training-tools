/**
 * What `scripts/compare-initials.ts` does, apart from reaching the database:
 * read the initials this app kept, ask identity about each teacher, and
 * compare. Here, not in the script, so it is tested with identity faked.
 *
 * Read-only: one SELECT, handed to `select`, and `lookUpTeachers()`, which
 * only reads. Delete with the script once the column has gone.
 */
import { lookUpTeachers } from '$lib/server/discord/identity';
import {
	compareInitials,
	type IdentityInitials,
	type InitialsComparison,
	type KeptInitials
} from '$lib/initials-comparison';

/** Every teacher, former ones included, with the initials the dropped column held. */
export const KEPT_INITIALS_SQL =
	'SELECT cid, initials, removed_at IS NOT NULL AS removed FROM teachers';

export type KeptInitialsRow = { cid: string | number; initials: string | null; removed: unknown };

export async function readInitialsComparison(
	env: Partial<Env>,
	select: (sql: string) => KeptInitialsRow[] | Promise<KeptInitialsRow[]>
): Promise<InitialsComparison> {
	const kept: KeptInitials[] = (await select(KEPT_INITIALS_SQL)).map((row) => ({
		cid: String(row.cid),
		initials: row.initials,
		removed: Boolean(row.removed)
	}));

	const lookup = await lookUpTeachers(
		env,
		kept.map((teacher) => teacher.cid)
	);
	const identity = new Map<string, IdentityInitials>([
		...[...lookup.known].map(([cid, user]) => [cid, { initials: user.initials }] as const),
		...lookup.unknown.map((cid) => [cid, 'unknown'] as const),
		...lookup.failed.map((cid) => [cid, 'failed'] as const)
	]);

	return compareInitials(kept, identity);
}
