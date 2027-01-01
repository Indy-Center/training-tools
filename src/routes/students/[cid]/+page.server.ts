import { error, fail } from '@sveltejs/kit';
import { canEditCertifications, isTrainingAdmin } from '$lib/utils/permissions';
import { panelGradesheets, readRecordsPanel } from '$lib/server/training-records';
import { requireRole, requireSession } from '$lib/server/guards';
import { setCertification, toggleEndorsement } from '$lib/server/certifications';
import { toastFromServer } from '@indy-center/centerline-svelte';
import { addComment, maySeeComments } from '$lib/server/comments';
import { mayOpenStudentPage, readStudentPage } from '$lib/server/student-page';
import { withRecords } from '$lib/server/timeline';
import { requestReads } from '$lib/server/teachers';
import { findCredential, isCertificationCode, requirementText } from '$lib/certifications';
import type { Actions, PageServerLoad } from './$types';

/**
 * The actions are staff-only, checked in each one: a form action runs before
 * any load, and `hooks.server.ts` proves only that a session exists.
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

	// Another facility's records are for training admins only. Every gradesheet
	// of the student's, on any request, is listed among them with its stored
	// result, and alone when VATUSA can't be read; the rest of the page loads
	// either way.
	const records = await readRecordsPanel(locals.db, platform?.env, params.cid, {
		otherFacilities: isTrainingAdmin(session.roles),
		now: new Date(),
		gradesheets: await panelGradesheets(locals.db, session, { cid: params.cid })
	});
	// The Log is everything on their CID: the sessions and exams among those records too.
	return {
		...data,
		timeline: withRecords(data.timeline, records.records),
		records: records.records,
		vatusaReadable: records.readable
	};
};

export const actions: Actions = {
	/**
	 * A comment on this controller's timeline, for anyone who may open the page
	 * (a 404 as the load gives, for anyone else) except the controller
	 * themselves. The save is `addComment()`, which `/teachers/[cid]` calls too.
	 */
	comment: async ({ locals, params, cookies, request }) => {
		const session = requireSession(locals);
		if (!(await mayOpenStudentPage(locals.db, session, params.cid))) error(404, 'Not found');
		if (!maySeeComments(session.user.cid, params.cid)) error(403, 'Forbidden');

		const data = await request.formData();
		const result = await addComment(locals.db, {
			cid: params.cid,
			authorCid: session.user.cid,
			text: String(data.get('comment') ?? ''),
			now: new Date()
		});
		if ('error' in result) return fail(400, { commentError: result.error });

		toastFromServer(cookies, 'success', 'Comment added.');
		return { success: true };
	},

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
