import type { NavItem, NavLink } from '@indy-center/centerline-svelte';
import {
	mdiAccountGroup,
	mdiCertificate,
	mdiChartBar,
	mdiClipboardCheck,
	mdiClockCheckOutline,
	mdiCog,
	mdiFileDocumentMultiple,
	mdiHumanMaleBoard,
	mdiSchool,
	mdiShieldAccount,
	mdiViewList
} from '@mdi/js';
import { asksForStudentView, STUDENT_VIEW_HREF } from '$lib/training-flow';
import type { User } from '$lib/user';
import { canEditCertifications, canManageTeachers, isTrainingAdmin } from '$lib/utils/permissions';

/** What the root layout's load says about who is looking. */
export type NavViewer = {
	user: User | undefined;
	roles: string[];
	isTeacher: boolean;
	landsOnTeach: boolean;
	/** Any Indy Center training record (`hasRecordsToShow`): what the Training records link waits for. */
	hasRecords: boolean;
};

/**
 * The header's navigation for whoever is looking: none signed out. Hiding an
 * item refuses nothing; every route keeps its own gate.
 */
export function navigation({
	user,
	roles,
	isTeacher,
	landsOnTeach,
	hasRecords
}: NavViewer): NavItem[] {
	if (!user) return [];

	const items: NavItem[] = [
		// The site opens on `/teach` for them, so the student view is linked by name.
		{ label: 'Training', href: landsOnTeach ? STUDENT_VIEW_HREF : '/', icon: mdiSchool },
		...(hasRecords
			? [{ label: 'Training records', href: '/records', icon: mdiFileDocumentMultiple }]
			: []),
		// On the teacher roster (VATUSA INS/MTR), not an identity role.
		...(isTeacher ? [{ label: 'Teach', href: '/teach', icon: mdiHumanMaleBoard }] : []),
		{ label: 'Waitlist', href: '/waitlist', icon: mdiChartBar }
	];

	const admin: NavLink[] = [
		...(canManageTeachers(roles)
			? [{ label: 'Teachers', href: '/teachers', icon: mdiAccountGroup }]
			: []),
		...(canEditCertifications(roles)
			? [{ label: 'Students', href: '/students', icon: mdiCertificate }]
			: []),
		...(isTrainingAdmin(roles)
			? [
					{ label: 'Audit', href: '/admin/audit', icon: mdiClipboardCheck },
					{ label: 'Courses', href: '/stats/courses', icon: mdiViewList },
					{ label: 'Currency', href: '/admin/currency', icon: mdiClockCheckOutline },
					{ label: 'Health', href: '/admin', icon: mdiCog }
				]
			: [])
	];
	if (admin.length > 0) items.push({ label: 'Admin', icon: mdiShieldAccount, children: admin });

	return items;
}

/**
 * The path the header marks as current: the page's own, except where a page
 * belongs under another link than its path says. `roles` are the viewer's:
 * a student's pages sit under whichever link the viewer reaches them by.
 * `own` is the page's own say that the viewer is the student it is about
 * (a gradesheet's `own`).
 */
export function currentNavPath(url: URL, roles: string[], own = false): string {
	const path = url.pathname;
	// A student's own records and gradesheet are reached from Training records.
	if (path.startsWith('/records/')) return '/records';
	if (path.startsWith('/gradesheets/')) {
		if (own) return '/records';
		return canEditCertifications(roles) ? '/students' : '/teach';
	}
	// Reached from the student view.
	if (path.startsWith('/enroll/')) return '/';
	// So a teacher's Training link, which names the view, marks.
	if (path === '/' && asksForStudentView(url)) return STUDENT_VIEW_HREF;
	// Admin › Students for whoever has that link; otherwise reached from Teach.
	if (path.startsWith('/students/')) return canEditCertifications(roles) ? '/students' : '/teach';
	// A training report and a lesson are reached from Teach.
	if (path.startsWith('/teach/')) return '/teach';
	return path;
}
