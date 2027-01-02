import type { Quarter } from '$lib/currency';
import { ctrsMode } from '$lib/ctrs';
import type { Database } from '$lib/server/db';
import { activityInsert } from '$lib/server/activity';
import { expectRosterDepartures } from '$lib/server/roster/sync';
import { removeFromRoster, VatusaError } from '$lib/server/vatusa';
import { getCurrencyReport } from './index';

/** Refusals in a row after which the rest are left untried: VATUSA is down, or the key is wrong. */
const STOP_AFTER_FAILURES = 3;

export type RemovalResult = {
	/** CIDs VATUSA removed. */
	removed: string[];
	/** CIDs VATUSA says were already off the roster. */
	gone: string[];
	/** CIDs left alone: not on the report as Not current. */
	skipped: string[];
	/** CIDs VATUSA refused or gave no answer for, each with what it said. */
	failed: { cid: string; why: string }[];
	/** CIDs not tried, after `stopped`. */
	untried: string[];
	/** Why the run stopped early, if it did. */
	stopped: string | null;
};

export type RemovalRefusal = { refused: string };

/**
 * Remove these controllers from the roster on VATUSA, for not being current in
 * `quarter`, each with the same reason. Lasting, and the only place the app
 * removes anyone.
 *
 * Only someone the report has as **Not current** for the quarter, worked out
 * afresh here, is removed: nobody current, exempt or not read yet, whatever
 * the page sent. `by` is the admin, who VATUSA takes a home removal from only
 * if they are the ATM or DATM; the first such refusal stops the run, since
 * every home removal would get it.
 *
 * In test mode (`CTRS_SUBMIT` anything but `live`) VATUSA is not called.
 *
 * The mirror is left to the roster sync, which sees them gone on its next run.
 * It is told to expect them (`expectRosterDepartures`), so however many go,
 * they don't trip its removal limit. Each removal is logged on the controller,
 * the reason for training admins only.
 */
export async function removeControllers(
	db: Database,
	env: Partial<Env> | undefined,
	quarter: Quarter,
	cids: readonly string[],
	reason: string,
	by: string,
	now: Date = new Date()
): Promise<RemovalResult | RemovalRefusal> {
	if (now < quarter.end) return { refused: `${quarter.label} is still under way.` };
	if (ctrsMode(env?.CTRS_SUBMIT) === 'test') {
		return { refused: 'The app is in test mode, so nobody was removed.' };
	}
	const apiKey = env?.VATUSA_API_KEY?.trim();
	if (!apiKey) return { refused: "VATUSA's API key is not set, so nobody was removed." };

	const report = await getCurrencyReport(db, env, quarter);
	if (report.positionsUnreadable) {
		return { refused: "The CMS's positions can't be read, so nobody's hours are known." };
	}
	const rows = new Map(report.rows.map((row) => [row.cid, row]));

	const result: RemovalResult = {
		removed: [],
		gone: [],
		skipped: [],
		failed: [],
		untried: [],
		stopped: null
	};
	let failuresInARow = 0;

	for (const cid of new Set(cids)) {
		const row = rows.get(cid);
		if (!row || row.standing.status !== 'not-current') {
			result.skipped.push(cid);
			continue;
		}
		if (result.stopped) {
			result.untried.push(cid);
			continue;
		}
		try {
			await removeFromRoster(apiKey, row, reason, by);
			result.removed.push(cid);
			failuresInARow = 0;
		} catch (error) {
			if (!(error instanceof VatusaError)) throw error;
			const alreadyGone = row.membership === 'home' ? error.status === 404 : error.status === 422;
			if (alreadyGone) {
				result.gone.push(cid);
				failuresInARow = 0;
				continue;
			}
			result.failed.push({ cid, why: error.message });
			failuresInARow += 1;
			if (error.status === 400 && /staff CID/i.test(error.message)) {
				result.stopped =
					'VATUSA takes the removal of a home controller only from the ATM or DATM, and you are neither there.';
			} else if (error.status === 403) {
				result.stopped = "VATUSA refused the app's API key.";
			} else if (failuresInARow >= STOP_AFTER_FAILURES) {
				result.stopped = `VATUSA refused ${STOP_AFTER_FAILURES} in a row.`;
			}
		}
	}

	// After the removals, which have happened whatever becomes of their record.
	try {
		await expectRosterDepartures(db, [...result.removed, ...result.gone], now);
		for (const cid of result.removed) {
			await activityInsert(db, {
				cid,
				event: 'roster.removed',
				detail: { note: `Not current for ${quarter.label}`, reason },
				actor: by,
				at: now
			});
		}
	} catch (error) {
		console.error('[training-tools] currency: a removal could not be logged', error);
	}

	return result;
}
