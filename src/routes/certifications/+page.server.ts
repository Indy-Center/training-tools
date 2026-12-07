import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';

/** Finding a controller moved to `/students`; a search keeps its `q`. */
export const load: PageServerLoad = ({ url }) => {
	redirect(308, `/students${url.search}`);
};
