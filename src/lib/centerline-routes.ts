/** Route ids already moved to Centerline; each page's own change adds its route, and the set goes once every page has moved. */
export const CENTERLINE_ROUTES: ReadonlySet<string> = new Set([
	'/students',
	'/students/[cid]',
	'/students/[cid]/enrollments/[key]',
	'/admin',
	'/admin/audit',
	'/teach/report/[id]',
	'/teachers',
	'/teachers/[cid]'
]);

/** Whether a page keeps the old dark backdrop under it: every page not yet moved. */
export function keepsDarkBackdrop(routeId: string | null): boolean {
	return !routeId || !CENTERLINE_ROUTES.has(routeId);
}
