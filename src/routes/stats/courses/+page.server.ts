import { COURSES } from '$lib/courses';
import { requireRole } from '$lib/server/guards';
import { isTrainingAdmin } from '$lib/utils/permissions';
import { getInTrainingCounts, getWaitlistStats } from '$lib/server/enrollments';
import {
	findGradesheetsCourse,
	getCurrentEditionNumber,
	isGradesheetsOn
} from '$lib/server/courses/gradesheets';
import type { PageServerLoad } from './$types';

/**
 * The list of courses, for training admins. `handle` turns anyone else away
 * from everything under `/stats/courses`, this path included; the load checks
 * again, as every admin page does. Custom Training has no page, so it isn't
 * listed.
 *
 * Waiting is `/waitlist`'s own count (`getWaitlistStats`). In training is
 * requests at In Training alone.
 */
export const load: PageServerLoad = async ({ locals, platform }) => {
	requireRole(locals, isTrainingAdmin);
	const now = new Date();
	const courses = COURSES.filter((course) => findGradesheetsCourse(course.code));

	const [waitlist, inTraining, rows] = await Promise.all([
		getWaitlistStats(locals.db),
		getInTrainingCounts(locals.db),
		Promise.all(
			courses.map(async (course) => {
				const [on, edition] = await Promise.all([
					isGradesheetsOn(locals.db, course.code),
					getCurrentEditionNumber(platform?.env, locals.db, course.code, now)
				]);
				return { course, on, edition };
			})
		)
	]);

	return {
		cmsUnreadable: rows.some((row) => row.edition.state === 'cms-unreadable'),
		courses: rows.map(({ course, on, edition }) => ({
			code: course.code,
			name: course.name,
			on,
			noEdition: edition.state === 'no-edition',
			edition: edition.number,
			inTraining: inTraining.get(course.code) ?? 0,
			waiting: waitlist.find((entry) => entry.code === course.code)?.waiting ?? 0
		}))
	};
};
