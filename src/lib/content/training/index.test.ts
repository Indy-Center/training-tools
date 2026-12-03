import { describe, expect, it } from 'vitest';
import { TRAINING_COPY } from './index';

describe('TRAINING_COPY', () => {
	it('gives extra courses a title and no body', () => {
		expect(TRAINING_COPY['extra-courses']).toEqual({ title: 'Extra courses', body: '' });
	});

	it('no longer points visitors to the optional training in the visiting copy', () => {
		const body = TRAINING_COPY['visiting-controller'].body;
		expect(body).not.toContain('optional self-led training');
		expect(body).toContain('fully unrestricted for visiting controllers');
	});
});
