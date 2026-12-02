import { mdiChartBar, mdiSchool } from '@mdi/js';
import { describe, expect, it } from 'vitest';
import { errorLinks, errorTitle } from './error-page';

describe('errorTitle', () => {
	it('names each status', () => {
		expect(errorTitle(404)).toBe('Page not found | Training | Indy Center');
		expect(errorTitle(403)).toBe('Not allowed | Training | Indy Center');
		expect(errorTitle(500)).toBe('Something went wrong | Training | Indy Center');
		expect(errorTitle(401)).toBe('Something went wrong | Training | Indy Center');
		expect(errorTitle(503)).toBe('Something went wrong | Training | Indy Center');
	});
});

describe('errorLinks', () => {
	it('offers Training and the waitlist when signed in', () => {
		expect(errorLinks(true)).toEqual([
			{ label: 'Training', href: '/', icon: mdiSchool },
			{ label: 'Waitlist', href: '/waitlist', icon: mdiChartBar }
		]);
	});

	it('offers none signed out', () => {
		expect(errorLinks(false)).toEqual([]);
	});
});
