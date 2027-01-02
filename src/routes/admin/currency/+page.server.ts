import { fail } from '@sveltejs/kit';
import { toastFromServer } from '@indy-center/centerline-svelte';
import { parseQuarter, quarterOf, quartersThrough } from '$lib/currency';
import {
	clearExemptions,
	getCurrencyReport,
	markEmailed,
	messageControllers,
	removeControllers,
	setExemptions
} from '$lib/server/currency';
import { requireRole } from '$lib/server/guards';
import { getPeople } from '$lib/server/roster';
import { isTrainingAdmin } from '$lib/utils/permissions';
import type { Actions, PageServerLoad } from './$types';

/** Discord takes 4096 characters in a message's body; well short of it. */
const MAX_MESSAGE_LENGTH = 1500;
const MAX_NOTE_LENGTH = 200;
const MAX_REASON_LENGTH = 500;

/**
 * The currency report: everyone on the roster, and whether each met a
 * quarter's activity requirement. `?quarter=2026-Q4` picks the quarter; the
 * one under way otherwise.
 *
 * Training admins only: `handle` turns anyone else away from `/admin`, and the
 * load and every action check again. The report carries members' emails,
 * which is why it is no wider.
 */
export const load: PageServerLoad = async ({ locals, platform, url }) => {
	requireRole(locals, isTrainingAdmin);
	const now = new Date();
	const quarters = quartersThrough(now);
	const asked = parseQuarter(url.searchParams.get('quarter'));
	const quarter = quarters.find((q) => q.id === asked?.id) ?? quarterOf(now);

	const report = await getCurrencyReport(locals.db, platform?.env, quarter);

	return {
		quarter: { id: quarter.id, label: quarter.label, start: quarter.start, end: quarter.end },
		/** Whether the quarter is still under way, so its hours can still grow. */
		underWay: now < quarter.end,
		quarters: quarters.map((q) => ({ id: q.id, label: q.label })),
		...report
	};
};

function selected(data: FormData): string[] {
	return data.getAll('cid').filter((cid): cid is string => typeof cid === 'string' && cid !== '');
}

function text(data: FormData, name: string): string {
	const value = data.get(name);
	return typeof value === 'string' ? value.trim() : '';
}

/**
 * The quarter the page was showing, from the form's `quarter` field, since a
 * form's action drops `?quarter=`. Undefined for anything the report does not list.
 */
function askedQuarter(data: FormData) {
	const asked = parseQuarter(text(data, 'quarter'));
	return quartersThrough(new Date()).find((quarter) => quarter.id === asked?.id);
}

const NO_QUARTER = 'Pick the quarter first.';

export const actions: Actions = {
	/**
	 * Message the selected controllers on Discord, each with the same text, and
	 * note on the quarter's report when each was reached.
	 */
	message: async ({ locals, request, platform }) => {
		requireRole(locals, isTrainingAdmin);
		const data = await request.formData();
		const cids = selected(data);
		const message = text(data, 'message');
		const quarter = askedQuarter(data);

		if (!quarter) return fail(400, { error: NO_QUARTER });
		if (cids.length === 0) return fail(400, { error: 'Select who to message first.' });
		if (!message) return fail(400, { error: 'Write the message first.' });
		if (message.length > MAX_MESSAGE_LENGTH) {
			return fail(400, { error: `Keep the message under ${MAX_MESSAGE_LENGTH} characters.` });
		}

		const result = await messageControllers(locals.db, platform?.env, quarter.id, cids, message);
		const people = await getPeople(locals.db);
		const named = (list: string[]) => list.map((cid) => people.get(cid)?.name ?? cid);

		return {
			messaged: {
				sent: result.sent,
				noAccount: named(result.noAccount),
				failed: named(result.failed)
			}
		};
	},

	/**
	 * Note on the quarter's report that the selected controllers were emailed
	 * now. Staff send the email themselves; this only records it.
	 */
	markEmailed: async ({ locals, request, cookies }) => {
		requireRole(locals, isTrainingAdmin);
		const data = await request.formData();
		const cids = selected(data);
		const quarter = askedQuarter(data);

		if (!quarter) return fail(400, { error: NO_QUARTER });
		if (cids.length === 0) return fail(400, { error: 'Select who was emailed first.' });

		const count = await markEmailed(locals.db, quarter.id, cids);
		toastFromServer(
			cookies,
			'success',
			`Marked ${count} ${count === 1 ? 'controller' : 'controllers'} as emailed.`
		);
	},

	/** Exempt the selected controllers, with one note, until it is cleared. */
	exempt: async ({ locals, request, cookies }) => {
		const session = requireRole(locals, isTrainingAdmin);
		const data = await request.formData();
		const cids = selected(data);
		const note = text(data, 'note');

		if (cids.length === 0) return fail(400, { error: 'Select who to exempt first.' });
		if (!note)
			return fail(400, { error: 'Say why in the note: a leave of absence, and until when.' });
		if (note.length > MAX_NOTE_LENGTH) {
			return fail(400, { error: `Keep the note under ${MAX_NOTE_LENGTH} characters.` });
		}

		const count = await setExemptions(locals.db, cids, note, session.user.cid);
		toastFromServer(
			cookies,
			'success',
			`Exempted ${count} ${count === 1 ? 'controller' : 'controllers'}.`
		);
	},

	/**
	 * Remove the selected controllers from the roster on VATUSA, for not being
	 * current in a quarter that has ended. Lasting. The page asks for the reason
	 * and then asks again before it posts here.
	 */
	remove: async ({ locals, request, platform }) => {
		const session = requireRole(locals, isTrainingAdmin);
		const data = await request.formData();
		const cids = selected(data);
		const reason = text(data, 'reason');
		const quarter = askedQuarter(data);

		if (!quarter) return fail(400, { error: 'Pick a quarter that has ended first.' });
		if (cids.length === 0) return fail(400, { error: 'Select who to remove first.' });
		if (!reason) return fail(400, { error: 'Give the reason for the removal.' });
		if (reason.length > MAX_REASON_LENGTH) {
			return fail(400, { error: `Keep the reason under ${MAX_REASON_LENGTH} characters.` });
		}

		const result = await removeControllers(
			locals.db,
			platform?.env,
			quarter,
			cids,
			reason,
			session.user.cid
		);
		if ('refused' in result) return fail(400, { error: result.refused });

		const people = await getPeople(locals.db);
		const name = (cid: string) => people.get(cid)?.name ?? cid;
		return {
			removal: {
				removed: result.removed.length,
				gone: result.gone.map(name),
				skipped: result.skipped.map(name),
				failed: result.failed.map(({ cid, why }) => `${name(cid)} (${why})`),
				untried: result.untried.length,
				stopped: result.stopped
			}
		};
	},

	/** Clear the selected controllers' exemptions. */
	clearExemption: async ({ locals, request, cookies }) => {
		requireRole(locals, isTrainingAdmin);
		const cids = selected(await request.formData());
		if (cids.length === 0) return fail(400, { error: 'Select whose exemption to clear first.' });

		const count = await clearExemptions(locals.db, cids);
		toastFromServer(
			cookies,
			'success',
			count === 0
				? 'None of those were exempted.'
				: `Cleared ${count} ${count === 1 ? 'exemption' : 'exemptions'}.`
		);
	}
};
