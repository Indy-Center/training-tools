import { describe, expect, it } from 'vitest';
import { studentResources } from './own-request';

describe('studentResources', () => {
	const plan = (urls: string[]) => ({
		resources: urls.map((url, i) => ({
			id: `r${i}`,
			title: `Doc ${i}`,
			url,
			teacherOnly: false,
			note: ''
		}))
	});

	it('links an absolute https address', () => {
		expect(studentResources(plan(['https://example.test/a']))).toEqual([
			{ title: 'Doc 0', url: 'https://example.test/a', linked: true }
		]);
	});

	it.each(['javascript:alert(1)', 'http://example.test/a', '/library/a', ''])(
		'does not link %j',
		(url) => {
			expect(studentResources(plan([url]))).toEqual([{ title: 'Doc 0', url, linked: false }]);
		}
	);

	it('leaves out teacher-only resources', () => {
		const resources = [
			{ id: 'r', title: 'Mine', url: 'https://example.test/a', teacherOnly: true, note: '' }
		];
		expect(studentResources({ resources })).toEqual([]);
	});
});
