import { describe, expect, it } from 'vitest';
import { auditConfirmation, auditWarning, mayComplete, nowHolds } from './audit';

const applied = { id: 'a', missing: [], appliedAt: new Date('2026-11-30T18:00:00Z') };
const notApplied = { id: 'b', missing: [], appliedAt: null };
const held = { id: 'c', missing: ['Training Completed', 'RE Completed'], appliedAt: null };

describe('auditWarning', () => {
	it('names what a held card lacks', () => {
		expect(auditWarning(held)).toBe(
			'On hold: the card is missing Training Completed, RE Completed, so no certification has been applied. Fill it in on the card, or move the card back if it is here by mistake. It is checked again every 10 minutes.'
		);
	});

	it('says a certification not yet applied is retried', () => {
		expect(auditWarning(notApplied)).toBe(
			'The certification for this course has not been applied yet. It is retried every 10 minutes, and the audit can be completed once it has.'
		);
	});

	it('has nothing to say once it is applied', () => {
		expect(auditWarning(applied)).toBeNull();
	});
});

describe('mayComplete', () => {
	it('waits until the certification is applied', () => {
		expect(mayComplete(notApplied, null)).toBe(false);
		expect(mayComplete(held, null)).toBe(false);
		expect(mayComplete(applied, null)).toBe(true);
	});

	it('waits while another row is posting', () => {
		expect(mayComplete(applied, 'other')).toBe(false);
	});
});

describe('auditConfirmation', () => {
	it("asks today's question, and is not a danger", () => {
		expect(auditConfirmation('Avery Quill')).toEqual({
			title: 'Audit complete for Avery Quill?',
			message: 'This moves the card to Completed and closes the request.',
			confirmLabel: 'Complete audit'
		});
	});
});

describe('nowHolds', () => {
	it('gives the certification, then each endorsement, with their long names', () => {
		expect(nowHolds('A-GC', ['S-LC', 'T2-CTR'])).toEqual([
			{ code: 'A-GC', name: 'Advanced Ground Control', kind: 'certification' },
			{ code: 'S-LC', name: 'Simple Local Control', kind: 'endorsement' },
			{ code: 'T2-CTR', name: 'Tier 2 Center', kind: 'endorsement' }
		]);
	});

	it('is empty for someone holding nothing', () => {
		expect(nowHolds(null, [])).toEqual([]);
	});
});
