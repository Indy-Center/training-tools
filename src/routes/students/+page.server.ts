import { canEditCertifications } from '$lib/utils/permissions';
import { requireRole } from '$lib/server/guards';
import { searchStudents } from '$lib/server/students';
import type { PageServerLoad } from './$types';

/**
 * Finding a controller. Certification staff and training admins (who hold every
 * `training:*` role); a teacher with neither is sent home. A GET with no
 * actions, so the load is the whole surface. `?q=` searches, `?open=1` keeps
 * those with an open request, `?page=` is the page of what they match (past the
 * end shows the last; anything but a whole number from 1 shows the first).
 */
export const load: PageServerLoad = async ({ locals, url }) => {
	requireRole(locals, canEditCertifications);

	const query = url.searchParams.get('q') ?? '';
	const open = url.searchParams.get('open') === '1';
	const asked = url.searchParams.get('page') ?? '';
	const page = /^\d+$/.test(asked) ? Number(asked) : 1;

	return { query, open, ...(await searchStudents(locals.db, query, open, page)) };
};
