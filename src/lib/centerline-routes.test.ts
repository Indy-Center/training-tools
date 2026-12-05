import { describe, expect, it } from 'vitest';
import { keepsDarkBackdrop } from './centerline-routes';

describe('keepsDarkBackdrop', () => {
	it('drops the backdrop for a moved page', () => {
		expect(keepsDarkBackdrop('/students')).toBe(false);
		expect(keepsDarkBackdrop('/students/[cid]')).toBe(false);
		expect(keepsDarkBackdrop('/students/[cid]/enrollments/[key]/report')).toBe(false);
		expect(keepsDarkBackdrop('/admin')).toBe(false);
		expect(keepsDarkBackdrop('/admin/audit')).toBe(false);
		expect(keepsDarkBackdrop('/teach/report/[id]')).toBe(false);
		expect(keepsDarkBackdrop('/teach')).toBe(false);
		expect(keepsDarkBackdrop('/teach/students')).toBe(false);
		expect(keepsDarkBackdrop('/teachers')).toBe(false);
		expect(keepsDarkBackdrop('/teachers/[cid]')).toBe(false);
		expect(keepsDarkBackdrop('/')).toBe(false);
		expect(keepsDarkBackdrop('/enroll/tier-2')).toBe(false);
		expect(keepsDarkBackdrop('/teach/lesson/[id]/finish')).toBe(false);
		expect(keepsDarkBackdrop('/gradesheets/[id]')).toBe(false);
		expect(keepsDarkBackdrop('/waitlist')).toBe(false);
		expect(keepsDarkBackdrop('/records')).toBe(false);
		expect(keepsDarkBackdrop('/records/[id]')).toBe(false);
	});

	it('keeps it for a page not yet moved, and for no route', () => {
		expect(keepsDarkBackdrop('/not/moved/yet')).toBe(true);
		expect(keepsDarkBackdrop(null)).toBe(true);
	});

	it('has dropped it for the correct page and the courses list', () => {
		expect(keepsDarkBackdrop('/gradesheets/[id]/correct')).toBe(false);
		expect(keepsDarkBackdrop('/stats/courses')).toBe(false);
	});

	it('never keeps it under the error page, with or without a route', () => {
		expect(keepsDarkBackdrop(null, true)).toBe(false);
		expect(keepsDarkBackdrop('/not/moved/yet', true)).toBe(false);
	});
});
