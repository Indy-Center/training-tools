import { describe, expect, it } from 'vitest';
import { vatusaEvaluationUrl } from './config';

describe('vatusaEvaluationUrl', () => {
	it("is VATUSA's promotion page for the controller", () => {
		expect(vatusaEvaluationUrl('1000001')).toBe(
			'https://www.vatusa.net/legacy/mgt/controller/1000001/promote'
		);
	});
});
