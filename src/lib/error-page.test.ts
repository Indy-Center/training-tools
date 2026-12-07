import { mdiChartBar, mdiSchool } from '@mdi/js';
import { describe, expect, it } from 'vitest';
import { errorLinks } from './error-page';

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
