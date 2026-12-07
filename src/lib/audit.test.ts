import { describe, expect, it } from 'vitest';
import { auditConfirmation, auditRowView, auditWarning, mayComplete, nowHolds } from './audit';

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

	// Its own posting shows as busy (which ignores presses), not as disabled.
	it('leaves the posting row enabled, to show as busy', () => {
		expect(mayComplete(applied, 'a')).toBe(true);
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

describe('auditRowView', () => {
	const base = {
		cid: '1000300',
		issueKey: 'TRK-81',
		course: 'T-RC',
		teacher: 'QX',
		examiner: 'EV',
		certification: 'A-GC',
		endorsements: ['S-LC']
	};

	it('shows an applied row in full', () => {
		expect(auditRowView({ ...base, ...applied })).toEqual({
			cardKey: 'TRK-81',
			cardHref: '/students/1000300/enrollments/TRK-81',
			courseName: 'Terminal Radar Control',
			taughtBy: 'QX',
			examinedBy: 'EV',
			holds: [
				{ code: 'A-GC', name: 'Advanced Ground Control', kind: 'certification' },
				{ code: 'S-LC', name: 'Simple Local Control', kind: 'endorsement' }
			],
			noCertification: false,
			appliedAt: applied.appliedAt,
			warning: null
		});
	});

	it('gives a held row its warning and no applied time', () => {
		const view = auditRowView({ ...base, ...held });
		expect(view.appliedAt).toBeNull();
		expect(view.warning).toMatch(/^On hold: the card is missing Training Completed, RE Completed/);
	});

	it('gives a not-applied row with no card, no teacher, no examiner and nothing held', () => {
		expect(
			auditRowView({
				...base,
				...notApplied,
				issueKey: null,
				teacher: null,
				examiner: null,
				certification: null,
				endorsements: []
			})
		).toMatchObject({
			cardKey: null,
			cardHref: null,
			taughtBy: '—',
			examinedBy: null,
			holds: [],
			noCertification: true,
			appliedAt: null,
			warning: expect.stringMatching(/^The certification for this course has not been applied yet/)
		});
	});

	it('says no certification beside endorsements alone', () => {
		const view = auditRowView({ ...base, ...applied, certification: null });
		expect(view.noCertification).toBe(true);
		expect(view.holds).toEqual([
			{ code: 'S-LC', name: 'Simple Local Control', kind: 'endorsement' }
		]);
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
