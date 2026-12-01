import { describe, expect, it } from 'vitest';
import type { User } from './user';
import { testSession } from '$lib/testing/identity';
import {
	atcRating,
	atcRatingId,
	displayName,
	email,
	isVatusaMember,
	operatingInitials
} from './user';

const user = (overrides: Partial<User> = {}): User =>
	testSession({ cid: '1234567', ...overrides }).user;

describe('displayName', () => {
	it("is identity's name for them", () => {
		expect(displayName(user({ name: 'Jo Rivera' }))).toBe('Jo Rivera');
	});

	it('falls back to the CID when identity has no name', () => {
		expect(displayName(user())).toBe('1234567');
	});
});

describe('ratings', () => {
	it('reads the short ATC rating', () => {
		expect(atcRating(user({ rating: 'S2' }))).toBe('S2');
	});

	it('returns undefined when VATSIM supplied no rating', () => {
		expect(atcRating(user())).toBeUndefined();
	});

	it.each([
		['OBS', 1],
		['S1', 2],
		['S2', 3],
		['S3', 4],
		['C1', 5],
		['C3', 7],
		['I1', 8],
		['I3', 10],
		['SUP', 11],
		['ADM', 12]
	])("gives %s VATSIM's id, %i", (rating, id) => {
		expect(atcRatingId(user({ rating }))).toBe(id);
	});

	it.each(['XX', 'SUS', 'toString', null])('gives an unknown rating, %s, no id', (rating) => {
		expect(atcRatingId(user({ rating }))).toBeNull();
	});
});

describe('operatingInitials', () => {
	it('returns initials when assigned', () => {
		expect(operatingInitials(user({ operatingInitials: 'JR' }))).toBe('JR');
	});

	it('returns undefined when unassigned', () => {
		expect(operatingInitials(user())).toBeUndefined();
	});
});

describe('email', () => {
	it('returns the email when identity has one', () => {
		expect(email(user({ email: 'jo@example.com' }))).toBe('jo@example.com');
		expect(email(user())).toBeUndefined();
	});
});

describe('isVatusaMember', () => {
	it('is true for the VATUSA division', () => {
		expect(isVatusaMember(user({ division: 'USA' }))).toBe(true);
		expect(isVatusaMember(user({ division: 'usa' }))).toBe(true);
	});

	it('is false for another division', () => {
		expect(isVatusaMember(user({ division: 'GBR' }))).toBe(false);
	});

	// Unknown must not read as VATUSA.
	it('is false when VATSIM did not say', () => {
		expect(isVatusaMember(user())).toBe(false);
	});
});
