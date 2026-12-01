import { afterEach, describe, expect, it, vi } from 'vitest';
import { formatInitialsComparison, initialsAgree } from '$lib/initials-comparison';
import { IDENTITY_ENV, fakeIdentity, usersWithInitials } from '$lib/testing/identity';
import { KEPT_INITIALS_SQL, readInitialsComparison } from './compare-initials';

/**
 * `npm run initials:compare`, apart from reaching the database: what this app
 * kept is handed in as the rows its one SELECT returns, and identity is faked
 * at `fetch`. Made-up people.
 */

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

const env: Partial<Env> = IDENTITY_ENV;

const KEPT = [
	{ cid: 1000001, initials: 'AB', removed: 0 }, // the same in identity
	{ cid: 1000002, initials: 'CD', removed: 0 }, // another pair in identity
	{ cid: 1000003, initials: 'EF', removed: 1 }, // identity doesn't know them
	{ cid: 1000004, initials: 'GH', removed: 0 }, // none in identity
	{ cid: 1000005, initials: null, removed: 0 }, // none here, a pair in identity
	{ cid: 1000006, initials: null, removed: 0 }, // none in either
	{ cid: 1000007, initials: null, removed: 1 } // none here, and identity doesn't know them
];

function compare(users: Parameters<typeof fakeIdentity>[0] = {}) {
	const identity = fakeIdentity({
		users: usersWithInitials({
			'1000001': 'AB',
			'1000002': 'ZZ',
			'1000004': null,
			'1000005': 'JK',
			'1000006': null
		}),
		...users
	});
	vi.stubGlobal('fetch', identity.fetch);
	const statements: string[] = [];
	const select = (sql: string) => {
		statements.push(sql);
		return KEPT;
	};
	return { identity, statements, comparison: readInitialsComparison(env, select) };
}

describe('initials:compare', () => {
	it('lists a differing pair, a CID identity does not know, and a missing pair', async () => {
		const comparison = await compare().comparison;

		expect(comparison).toEqual({
			teachers: 7,
			matching: 1,
			differing: [{ cid: '1000002', removed: false, kept: 'CD', identity: 'ZZ' }],
			unknown: [{ cid: '1000003', removed: true, kept: 'EF', identity: null }],
			missing: [{ cid: '1000004', removed: false, kept: 'GH', identity: null }],
			gaining: [{ cid: '1000005', removed: false, kept: null, identity: 'JK' }],
			unknownWithNone: [{ cid: '1000007', removed: true, kept: null, identity: null }],
			noneInEither: [{ cid: '1000006', removed: false, kept: null, identity: null }],
			failed: []
		});
		expect(initialsAgree(comparison)).toBe(false);
		expect(formatInitialsComparison(comparison)).toBe(
			[
				'Teachers compared: 7',
				'The same pair in both: 1',
				'',
				'A different pair in identity (1)',
				'  1000002: CD here, ZZ in identity',
				'',
				'Not known to identity (they have never signed in) (1)',
				'  1000003 (former teacher): EF here',
				'',
				'No initials in identity (1)',
				'  1000004: GH here',
				'',
				'Initials in identity and none here (for information: they gain them) (1)',
				'  1000005: JK in identity',
				'',
				'Not known to identity, and no initials here (for information: nothing is lost) (1)',
				'  1000007 (former teacher)',
				'',
				'No initials in identity or here (for information: nothing is lost) (1)',
				'  1000006',
				'',
				'Fix each teacher listed above in identity, or on their profile, before the column is dropped.',
				''
			].join('\n')
		);
	});

	it('makes no write: one SELECT here, and only reads of identity', async () => {
		const { identity, statements, comparison } = compare();
		await comparison;

		expect(statements).toEqual([KEPT_INITIALS_SQL]);
		expect(KEPT_INITIALS_SQL).toMatch(/^SELECT\b[^;]*$/);
		// One token, then a GET per teacher.
		const token = identity.requests.filter((request) => request.url.endsWith('/oauth/token'));
		expect(token).toHaveLength(1);
		const others = identity.requests.filter((request) => !request.url.endsWith('/oauth/token'));
		expect(others.map((request) => request.method)).toEqual(Array(7).fill('GET'));
		expect(others.every((request) => request.url.includes('/api/users/'))).toBe(true);
	});

	it('says so when identity could not be asked, rather than calling them unknown', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const comparison = await compare({ token: 500 }).comparison;

		expect(comparison.failed).toEqual(KEPT.map((row) => String(row.cid)));
		expect(comparison.unknown).toEqual([]);
		expect(initialsAgree(comparison)).toBe(false);
		expect(formatInitialsComparison(comparison)).toContain(
			'Identity could not be asked: run this again (7)'
		);
	});

	it('has nothing to fix when every pair kept here is identity’s too, and still lists who has none', async () => {
		vi.stubGlobal(
			'fetch',
			fakeIdentity({ users: usersWithInitials({ '1000001': 'ab', '1000002': null }) }).fetch
		);
		const comparison = await readInitialsComparison(env, () => [
			{ cid: '1000001', initials: 'AB', removed: 0 },
			{ cid: '1000002', initials: null, removed: 0 },
			// Never signed in, and nothing kept here either.
			{ cid: '1000003', initials: null, removed: 1 }
		]);

		expect(initialsAgree(comparison)).toBe(true);
		expect(formatInitialsComparison(comparison)).toBe(
			[
				'Teachers compared: 3',
				'The same pair in both: 1',
				'',
				'Not known to identity, and no initials here (for information: nothing is lost) (1)',
				'  1000003 (former teacher)',
				'',
				'No initials in identity or here (for information: nothing is lost) (1)',
				'  1000002',
				'',
				'Nothing to fix: no teacher loses or changes their initials.',
				''
			].join('\n')
		);
	});
});
