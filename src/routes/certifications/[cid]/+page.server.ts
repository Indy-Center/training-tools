import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';

/** One controller's page moved to `/students/[cid]`. */
export const load: PageServerLoad = ({ params }) => {
	redirect(308, `/students/${params.cid}`);
};
