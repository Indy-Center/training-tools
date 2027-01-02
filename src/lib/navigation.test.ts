import { describe, expect, it } from 'vitest';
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
import type { User } from '$lib/user';
import { currentNavPath, navigation } from './navigation';
import { Role } from './utils/permissions';

const user: User = {
	cid: '1700123',
	name: 'Pat Example',
	rating: 'S1',
	division: 'USA',
	email: null,
	operatingInitials: null,
	discordId: null
};

const student = { user, roles: [], isTeacher: false, landsOnTeach: false, hasRecords: true };

const TRAINING = { label: 'Training', href: '/', icon: mdiSchool };
const RECORDS = { label: 'Training records', href: '/records', icon: mdiFileDocumentMultiple };
const TEACH = { label: 'Teach', href: '/teach', icon: mdiHumanMaleBoard };
const WAITLIST = { label: 'Waitlist', href: '/waitlist', icon: mdiChartBar };
const TEACHERS = { label: 'Teachers', href: '/teachers', icon: mdiAccountGroup };
const CONTROLLERS = { label: 'Students', href: '/students', icon: mdiCertificate };
const AUDIT = { label: 'Audit', href: '/admin/audit', icon: mdiClipboardCheck };
const COURSES = { label: 'Courses', href: '/stats/courses', icon: mdiViewList };
const CURRENCY = { label: 'Currency', href: '/admin/currency', icon: mdiClockCheckOutline };
const HEALTH = { label: 'Health', href: '/admin', icon: mdiCog };
const admin = (...children: object[]) => ({ label: 'Admin', icon: mdiShieldAccount, children });

describe('navigation', () => {
	it('is empty signed out', () => {
		expect(navigation({ ...student, user: undefined })).toEqual([]);
	});

	it('leaves out Training records for someone with no gradesheet and no open request', () => {
		expect(navigation({ ...student, hasRecords: false })).toEqual([TRAINING, WAITLIST]);
	});

	it('gives a student their training, records and the waitlist, and no Admin', () => {
		expect(navigation(student)).toEqual([TRAINING, RECORDS, WAITLIST]);
	});

	it('gives a teacher who lands on /teach Teach, and the student view by name', () => {
		expect(navigation({ ...student, isTeacher: true, landsOnTeach: true })).toEqual([
			{ ...TRAINING, href: '/?view=student' },
			RECORDS,
			TEACH,
			WAITLIST
		]);
	});

	it('gives a teacher with training still to take the bare /', () => {
		expect(navigation({ ...student, isTeacher: true })).toEqual([
			TRAINING,
			RECORDS,
			TEACH,
			WAITLIST
		]);
	});

	it('puts Teachers alone under Admin for training:teachers:manage', () => {
		expect(navigation({ ...student, roles: [Role.TEACHERS] })).toEqual([
			TRAINING,
			RECORDS,
			WAITLIST,
			admin(TEACHERS)
		]);
	});

	it('puts Students alone under Admin for training:certifications:edit', () => {
		expect(navigation({ ...student, roles: [Role.CERTIFICATIONS] })).toEqual([
			TRAINING,
			RECORDS,
			WAITLIST,
			admin(CONTROLLERS)
		]);
	});

	it('adds no Admin for training:students:manage, whose page is the Waitlist', () => {
		expect(navigation({ ...student, roles: [Role.STUDENTS] })).toEqual([
			TRAINING,
			RECORDS,
			WAITLIST
		]);
	});

	it('gives training:admin every Admin page, in order', () => {
		expect(navigation({ ...student, roles: [Role.ADMIN] })).toEqual([
			TRAINING,
			RECORDS,
			WAITLIST,
			admin(TEACHERS, CONTROLLERS, AUDIT, COURSES, CURRENCY, HEALTH)
		]);
	});
});

describe('currentNavPath', () => {
	const at = (path: string, roles: string[] = []) =>
		currentNavPath(new URL(path, 'https://training.example.test'), roles);

	it('is the path for most pages', () => {
		expect(at('/waitlist')).toBe('/waitlist');
		expect(at('/admin/audit?page=2')).toBe('/admin/audit');
		expect(at('/')).toBe('/');
	});

	it("marks one of Admin's links from each page under Admin", () => {
		const links = ['/teachers', '/students', '/admin/audit', '/stats/courses', '/admin'];
		const all = [Role.ADMIN];
		expect(at('/admin', all)).toBe('/admin');
		expect(at('/admin/audit', all)).toBe('/admin/audit');
		expect(at('/stats/courses', all)).toBe('/stats/courses');
		expect(at('/stats/courses/ILS', all)).toBe('/stats/courses/ILS');
		expect(at('/teachers/1000123', all)).toBe('/teachers/1000123');
		for (const path of ['/admin', '/admin/audit', '/stats/courses/ILS', '/teachers/1000123']) {
			const marked = at(path, all);
			const own = links.filter((href) => marked === href || marked.startsWith(`${href}/`));
			expect(own.length).toBeGreaterThan(0);
		}
	});

	it('marks Training from an enrollment page', () => {
		expect(at('/enroll/tier-2')).toBe('/');
	});

	it("passes the student view itself, so a teacher's Training link marks", () => {
		expect(at('/?view=student')).toBe('/?view=student');
	});

	it('marks Teach from a training report and a lesson', () => {
		expect(at('/teach/report/1')).toBe('/teach');
		expect(at('/teach/lesson/new')).toBe('/teach');
	});

	it("marks Admin › Students from a student's pages for anyone with the Students link", () => {
		expect(at('/students/1000123', [Role.ADMIN])).toBe('/students');
		expect(at('/students/1000123/certifications', [Role.CERTIFICATIONS])).toBe('/students');
		expect(at('/students', [Role.CERTIFICATIONS])).toBe('/students');
	});

	it("marks Teach from a student's pages for a teacher without the Students link", () => {
		expect(at('/students/1000123')).toBe('/teach');
		expect(at('/students/1000123', [Role.STUDENTS, Role.TEACHERS])).toBe('/teach');
	});

	describe('a gradesheet and a record', () => {
		const as = (path: string, roles: string[], own = false) =>
			currentNavPath(new URL(path, 'https://training.example.test'), roles, own);

		it('marks Admin › Students for whoever has that link', () => {
			expect(as('/gradesheets/g1', [Role.ADMIN])).toBe('/students');
			expect(as('/gradesheets/g1/correct', [Role.CERTIFICATIONS])).toBe('/students');
		});

		it('marks Teach for another teacher', () => {
			expect(as('/gradesheets/g1', [])).toBe('/teach');
			expect(as('/gradesheets/g1/correct', [Role.TEACHERS])).toBe('/teach');
		});

		it("marks Training records on the student's own gradesheet, whatever their roles", () => {
			expect(as('/gradesheets/g1', [], true)).toBe('/records');
			expect(as('/gradesheets/g1', [Role.ADMIN], true)).toBe('/records');
		});

		it('marks Training records on a record', () => {
			expect(as('/records/42', [])).toBe('/records');
			expect(as('/records/42', [Role.ADMIN])).toBe('/records');
		});
	});
});
