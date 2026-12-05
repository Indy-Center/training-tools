/** Route ids already moved to Centerline; each page's own change adds its route, and the set goes once every page has moved. */
export const CENTERLINE_ROUTES: ReadonlySet<string> = new Set([
	'/',
	'/students',
	'/students/[cid]',
	'/students/[cid]/enrollments/[key]',
	'/students/[cid]/enrollments/[key]/report',
	'/admin',
	'/admin/audit',
	'/stats/courses/[code]',
	'/teach',
	'/teach/students',
	'/teach/report/[id]',
	'/teach/lesson/new',
	'/teach/lesson/[id]',
	'/teach/lesson/[id]/finish',
	'/gradesheets/[id]',
	'/gradesheets/[id]/correct',
	'/stats/courses',
	'/teachers',
	'/teachers/[cid]',
	'/enroll/tier-2',
	'/waitlist',
	'/waitlist/enroll',
	'/records',
	'/records/[id]'
]);

/** Whether a page keeps the old dark backdrop under it: every page not yet moved. The error page is Centerline's and never does, though it has no route id. */
export function keepsDarkBackdrop(routeId: string | null, error = false): boolean {
	if (error) return false;
	return !routeId || !CENTERLINE_ROUTES.has(routeId);
}
