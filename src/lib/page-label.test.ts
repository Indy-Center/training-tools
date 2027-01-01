import { describe, expect, it } from 'vitest';
import { pageLabel } from './page-label';

describe('pageLabel', () => {
	it('reads the current page and the count', () => {
		expect(pageLabel(2, 3)).toBe('Page 2 of 3');
		expect(pageLabel(1, 12)).toBe('Page 1 of 12');
	});

	it('reads nothing for one page or none', () => {
		expect(pageLabel(1, 1)).toBeUndefined();
		expect(pageLabel(1, 0)).toBeUndefined();
	});

	it('keeps a page outside the list inside it', () => {
		expect(pageLabel(9, 3)).toBe('Page 3 of 3');
		expect(pageLabel(0, 3)).toBe('Page 1 of 3');
	});
});
