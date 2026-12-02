import { error, fail } from '@sveltejs/kit';
import { canEditCertifications, isTrainingAdmin } from '$lib/utils/permissions';
import { readRecordsPanel } from '$lib/server/training-records';
import { requireRole, requireSession } from '$lib/server/guards';
import { setCertification, toggleEndorsement } from '$lib/server/certifications';
import { readStudentPage } from '$lib/server/student-page';
import { requestReads } from '$lib/server/teachers';
import { findCredential, isCertificationCode, requirementText } from '$lib/certifications';
import type { Actions, PageServerLoad } from './$types';

/**
 * The actions are staff-only, checked in each one: a form action runs before
 * any load, and `hooks.server.ts` proves only that a session exists. See
 * decisions/0004-gate-in-handle-not-layout.md
 */
const requireCertificationEditor = (locals: App.Locals) =>
	requireRole(locals, canEditCertifications);

/**
 * One controller, for certification staff and training admins, and for a
 * teacher who may open one of their requests. Anyone else gets the 404 a CID
 * with no roster row and no request gets, so the page says nothing about who
 * exists.
 */
export const load: PageServerLoad = async ({ locals, params, platform }) => {
	const session = requireSession(locals);
	const data = await readStudentPage(
		locals.db,
		requestReads({ locals, platform }),
		session,
		params.cid
	);
	if (!data) error(404, 'Not found');

	// Another facility's records are for training admins only. Null: VATUSA
	// can't be read, and the rest of the page loads.
	const records = await readRecordsPanel(locals.db, platform?.env, params.cid, {
		otherFacilities: isTrainingAdmin(session.roles),
		now: new Date()
	});
	return { ...data, records: records.readable ? records.records : null };
};

export const actions: Actions = {
	/**
	 * Both actions are **named**. SvelteKit throws
	 * "When using named actions, the default action cannot be used" the moment a
	 * `default` sits alongside a named one, which silently breaks every POST to
	 * the route — exactly how `/enroll` broke in DEV-108.
	 */
	setCertification: async ({ locals, params, platform, request }) => {
		const session = requireCertificationEditor(locals);

		const data = await request.formData();
		const raw = String(data.get('certification') ?? '');
		// An empty value is "no certification", which is a legitimate choice.
		const code = raw === '' ? null : raw;

		if (code !== null && !isCertificationCode(code)) {
			return fail(400, { formError: `${code} is not a certification` });
		}

		try {
			await setCertification(locals.db, platform?.env, params.cid, code, session.user.cid);
		} catch (err) {
			console.error('[training-tools] setCertification failed', err);
			return fail(500, { formError: 'Could not update the certification.' });
		}

		return { success: true };
	},

	toggleEndorsement: async ({ locals, params, platform, request }) => {
		const session = requireCertificationEditor(locals);

		const data = await request.formData();
		const code = String(data.get('endorsement') ?? '');

		if (findCredential(code)?.kind !== 'endorsement') {
			return fail(400, { formError: `${code} is not an endorsement` });
		}

		try {
			const outcome = await toggleEndorsement(
				locals.db,
				platform?.env,
				params.cid,
				code,
				session.user.cid
			);
			if (outcome === 'not-eligible') {
				return fail(400, {
					formError: `${code} can only be held with ${requirementText(code)}.`
				});
			}
		} catch (err) {
			console.error('[training-tools] toggleEndorsement failed', err);
			return fail(500, { formError: 'Could not update the endorsement.' });
		}

		return { success: true };
	}
};
