import type { NavItem, NavLink } from '@indy-center/centerline-svelte';
import {
	mdiAccountGroup,
	mdiCertificate,
	mdiChartBar,
	mdiClipboardCheck,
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
	/** A gradesheet or an open request: what the Training records link waits for. */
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
					{ label: 'Health', href: '/admin', icon: mdiCog }
				]
			: [])
	];
	if (admin.length > 0) items.push({ label: 'Admin', icon: mdiShieldAccount, children: admin });

	return items;
}

/**
 * The path the header marks as current: the page's own, except where a page
 * belongs under another link than its path says.
 */
export function currentNavPath(url: URL): string {
	const path = url.pathname;
	// Reached from the student view.
	if (path.startsWith('/enroll/')) return '/';
	// So a teacher's Training link, which names the view, marks.
	if (path === '/' && asksForStudentView(url)) return STUDENT_VIEW_HREF;
	// A student, a training report and a lesson are reached from Teach.
	if (path.startsWith('/students/') || path.startsWith('/teach/')) return '/teach';
	return path;
}
