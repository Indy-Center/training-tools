import { describe, expect, it } from 'vitest';
import { highestCertification } from './certifications';
import { resolvePlacement } from './course-placement';
import { isDueTier2 } from './training-flow';
import { isOpenToStudent, ownStanding, type StandingRequest } from './own-standing';

let made = 0;
function request(fields: Partial<StandingRequest> = {}): StandingRequest {
	made += 1;
	return {
		id: `req-${made}`,
		course: 'S-LC',
		status: 'in-training',
		createdAt: new Date('2026-06-01T12:00:00Z'),
		withdrawnAt: null,
		rosterRemovedAt: null,
		restoreClosedAt: null,
		...fields
	};
}

describe('ownStanding: the request open to the student', () => {
	it('is their request in flight', () => {
		const training = request({ status: 'in-training' });
		expect(ownStanding({ requests: [training], held: ['S-GC'] }).open).toBe(training);
	});

	it('is none at Audit', () => {
		const audit = request({ status: 'certification-update' });
		expect(ownStanding({ requests: [audit], held: ['S-GC'] }).open).toBeNull();
	});

	it('is none once a request is completed, removed or withdrawn', () => {
		const requests = [
			request({ status: 'completed' }),
			request({ status: 'removed' }),
			request({ status: 'withdrawn', withdrawnAt: new Date('2026-06-02T12:00:00Z') }),
			// Withdrawn here before the card's status was read back.
			request({ status: 'waitlist', withdrawnAt: new Date('2026-06-02T12:00:00Z') })
		];
		expect(ownStanding({ requests, held: [] }).open).toBeNull();
	});

	it('is a request in its restore window, paused', () => {
		const paused = request({
			status: 'removed',
			rosterRemovedAt: new Date('2026-06-03T12:00:00Z'),
			restoreClosedAt: null
		});
		expect(ownStanding({ requests: [paused], held: [] }).open).toBe(paused);
	});

	it('is not one whose restore window has closed', () => {
		const expired = request({
			status: 'removed',
			rosterRemovedAt: new Date('2026-06-03T12:00:00Z'),
			restoreClosedAt: new Date('2026-07-03T12:00:00Z')
		});
		expect(ownStanding({ requests: [expired], held: [] }).open).toBeNull();
	});

	it('is the newer request when one is at Audit and a newer one is open', () => {
		const audit = request({
			course: 'S-LC',
			status: 'certification-update',
			createdAt: new Date('2026-03-01T12:00:00Z')
		});
		const next = request({
			course: 'A-GC',
			status: 'waitlist',
			createdAt: new Date('2026-06-01T12:00:00Z')
		});
		expect(ownStanding({ requests: [audit, next], held: ['S-GC'] }).open).toBe(next);
	});

	it('is the newer of two open, when a card is dragged off Audit by hand', () => {
		const draggedBack = request({
			course: 'S-LC',
			status: 'in-training',
			createdAt: new Date('2026-03-01T12:00:00Z')
		});
		const newer = request({
			course: 'A-GC',
			status: 'waitlist',
			createdAt: new Date('2026-06-01T12:00:00Z')
		});
		expect(ownStanding({ requests: [draggedBack, newer], held: ['S-GC'] }).open).toBe(newer);
		expect(ownStanding({ requests: [newer, draggedBack], held: ['S-GC'] }).open).toBe(newer);
	});

	it('does not bring back the audited request once the newer is withdrawn', () => {
		const audit = request({
			status: 'certification-update',
			createdAt: new Date('2026-03-01T12:00:00Z')
		});
		const withdrawn = request({
			course: 'A-GC',
			status: 'withdrawn',
			withdrawnAt: new Date('2026-06-02T12:00:00Z'),
			createdAt: new Date('2026-06-01T12:00:00Z')
		});
		expect(ownStanding({ requests: [audit, withdrawn], held: ['S-GC'] }).open).toBeNull();
	});
});

describe('isOpenToStudent, for one request named by id', () => {
	it('is the same rule ownStanding chooses by', () => {
		expect(isOpenToStudent(request({ status: 'rating-exam' }))).toBe(true);
		expect(isOpenToStudent(request({ status: 'needs-catp' }))).toBe(true);
		expect(isOpenToStudent(request({ status: 'certification-update' }))).toBe(false);
		expect(isOpenToStudent(request({ status: 'completed' }))).toBe(false);
	});
});

describe('ownStanding: what counts as held', () => {
	it('counts the course at Audit as held for what comes next, and shows only what is really held', () => {
		const audit = request({ course: 'S-LC', status: 'certification-update' });
		const standing = ownStanding({ requests: [audit], held: ['S-GC'] });

		expect(standing.held).toEqual(['S-GC']);
		expect([...standing.heldForNext].sort()).toEqual(['S-GC', 'S-LC']);
		// So the enrol view no longer offers the course they just finished.
		expect(resolvePlacement({ held: standing.heldForNext }).options).toEqual(['A-GC']);
		expect(resolvePlacement({ held: standing.held }).options).toEqual(['S-LC', 'A-GC']);
	});

	it('counts a certification at Audit above the one held', () => {
		const audit = request({ course: 'E-RC', status: 'certification-update' });
		const { heldForNext } = ownStanding({ requests: [audit], held: ['T-RC', 'S-LC'] });

		expect(highestCertification(heldForNext)?.code).toBe('E-RC');
		// Which is what offers them Tier 2.
		expect(isDueTier2(heldForNext)).toBe(true);
	});

	it('lists a credential once when it is already held', () => {
		const audit = request({ course: 'S-LC', status: 'certification-update' });
		expect(ownStanding({ requests: [audit], held: ['S-GC', 'S-LC'] }).heldForNext).toEqual([
			'S-GC',
			'S-LC'
		]);
	});

	it('adds nothing for a course that earns no credential', () => {
		const audit = request({ course: 'CUSTOM', status: 'certification-update' });
		expect(ownStanding({ requests: [audit], held: ['S-GC'] }).heldForNext).toEqual(['S-GC']);
	});

	it('adds nothing for a request no longer at Audit, or withdrawn there', () => {
		const requests = [
			request({ course: 'S-LC', status: 'in-training' }),
			request({ course: 'A-GC', status: 'completed' }),
			request({
				course: 'A-LC',
				status: 'certification-update',
				withdrawnAt: new Date('2026-06-02T12:00:00Z')
			})
		];
		expect(ownStanding({ requests, held: ['S-GC'] }).heldForNext).toEqual(['S-GC']);
	});
});

describe('ownStanding: the course just finished', () => {
	it('is the request at Audit, with none open', () => {
		const audit = request({ course: 'S-LC', status: 'certification-update' });
		expect(ownStanding({ requests: [audit], held: ['S-GC'] }).finished).toBe(audit);
	});

	it('is the newest of two at Audit', () => {
		const older = request({
			course: 'S-GC',
			status: 'certification-update',
			createdAt: new Date('2026-01-01T12:00:00Z')
		});
		const newer = request({
			course: 'S-LC',
			status: 'certification-update',
			createdAt: new Date('2026-05-01T12:00:00Z')
		});
		expect(ownStanding({ requests: [newer, older], held: [] }).finished).toBe(newer);
	});

	it('is none while a newer request is open: that one is shown instead', () => {
		const audit = request({
			status: 'certification-update',
			createdAt: new Date('2026-01-01T12:00:00Z')
		});
		const next = request({ course: 'A-LC', status: 'waitlist' });
		expect(ownStanding({ requests: [audit, next], held: [] }).finished).toBeNull();
	});

	it('is none for a request completed, or withdrawn at Audit', () => {
		const requests = [
			request({ status: 'completed' }),
			request({ status: 'certification-update', withdrawnAt: new Date('2026-06-02T12:00:00Z') })
		];
		expect(ownStanding({ requests, held: [] }).finished).toBeNull();
	});
});
