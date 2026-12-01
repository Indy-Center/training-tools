import { describe, expect, it } from 'vitest';
import { loginUrl } from './identity-links';

describe('loginUrl', () => {
	it('encodes the return URL so query strings survive the round trip', () => {
		expect(loginUrl('https://training.flyindycenter.com/enroll?course=gnd&x=1')).toBe(
			'/login?return_url=https%3A%2F%2Ftraining.flyindycenter.com%2Fenroll%3Fcourse%3Dgnd%26x%3D1'
		);
	});
});
