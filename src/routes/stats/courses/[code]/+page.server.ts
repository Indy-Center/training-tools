import { error, fail } from '@sveltejs/kit';
import { toastFromServer } from '@indy-center/centerline-svelte';
import { isTrainingAdmin } from '$lib/utils/permissions';
import { requireRole } from '$lib/server/guards';
import {
	findGradesheetsCourse,
	getEditionState,
	isGradesheetsOn,
	setGradesheets
} from '$lib/server/courses/gradesheets';
import { readCourseReport } from '$lib/server/courses/report';
import type { Actions, PageServerLoad } from './$types';

/**
 * One course, for training admins: its gradesheets switch, and its report
 * (averages, reasons and times) on the edition `?edition=` names.
 *
 * Training admins only. `handle` turns anyone else away from everything under
 * `/stats/courses`; the load and the action check again, as every admin page
 * does. Custom Training and a code that is no course are a 404.
 */
export const load: PageServerLoad = async ({ locals, params, platform, url }) => {
	requireRole(locals, isTrainingAdmin);
	const course = findGradesheetsCourse(params.code);
	if (!course) error(404, 'Not found');
	const now = new Date();

	const [on, edition, report] = await Promise.all([
		isGradesheetsOn(locals.db, course.code),
		getEditionState(platform?.env, locals.db, course.code, now),
		readCourseReport(platform?.env, locals.db, course, url.searchParams.get('edition'), now)
	]);

	return {
		course: { code: course.code, label: course.label },
		on,
		edition,
		/**
		 * The report's edition picker, the edition shown, and the report: null with
		 * no gradesheets, and while the edition can't be read (`unreadable`).
		 */
		...report
	};
};

export const actions: Actions = {
	/**
	 * Sets the switch to what the form sends: `on` when on, nothing when off,
	 * as a checkbox does.
	 */
	switch: async ({ locals, params, platform, request, cookies }) => {
		const session = requireRole(locals, isTrainingAdmin);
		const course = findGradesheetsCourse(params.code);
		if (!course) error(404, 'Not found');

		const on = (await request.formData()).get('on') === 'on';
		const result = await setGradesheets(platform?.env, locals.db, {
			code: course.code,
			on,
			actor: session.user.cid,
			now: new Date()
		});
		if (!result.ok) return fail(result.status, { switchError: result.message });

		toastFromServer(cookies, 'success', `Gradesheets are ${on ? 'on' : 'off'} for ${course.code}.`);
	}
};
