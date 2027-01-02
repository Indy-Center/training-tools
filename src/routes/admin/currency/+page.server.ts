import { fail } from '@sveltejs/kit';
import { toastFromServer } from '@indy-center/centerline-svelte';
import { parseQuarter, quarterOf, quartersThrough } from '$lib/currency';
import {
	clearExemptions,
	getCurrencyReport,
	messageControllers,
	setExemptions
} from '$lib/server/currency';
import { requireRole } from '$lib/server/guards';
import { getPeople } from '$lib/server/roster';
import { isTrainingAdmin } from '$lib/utils/permissions';
import type { Actions, PageServerLoad } from './$types';

/** Discord takes 4096 characters in a message's body; well short of it. */
const MAX_MESSAGE_LENGTH = 1500;
const MAX_NOTE_LENGTH = 200;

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

export const actions: Actions = {
	/** Message the selected controllers on Discord, each with the same text. */
	message: async ({ locals, request, platform }) => {
		requireRole(locals, isTrainingAdmin);
		const data = await request.formData();
		const cids = selected(data);
		const message = text(data, 'message');

		if (cids.length === 0) return fail(400, { error: 'Select who to message first.' });
		if (!message) return fail(400, { error: 'Write the message first.' });
		if (message.length > MAX_MESSAGE_LENGTH) {
			return fail(400, { error: `Keep the message under ${MAX_MESSAGE_LENGTH} characters.` });
		}

		const result = await messageControllers(locals.db, platform?.env, cids, message);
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
