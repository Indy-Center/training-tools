import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IDENTITY_ENV, fakeIdentity } from '$lib/testing/identity';
import { lookUpTeachers } from './identity';

/** Reading teachers from identity, faked over `fetch`. */

beforeEach(() => {
	vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

const env: Partial<Env> = IDENTITY_ENV;

function identity(answers: Parameters<typeof fakeIdentity>[0]) {
	const fake = fakeIdentity(answers);
	vi.stubGlobal('fetch', fake.fetch);
	return fake;
}

describe('lookUpTeachers', () => {
	it("gives each teacher's preferred name, initials and pronouns, with one token for them all", async () => {
		const fake = identity({
			users: {
				'1000001': {
					sub: '1000001',
					preferred_name: ' Jo Rivera ',
					operating_initials: 'JR',
					pronouns: 'they/them'
				},
				'1000002': { sub: '1000002', preferred_name: null, operating_initials: null },
				'1000003': {
					sub: '1000003',
					preferred_name: ' ',
					operating_initials: '',
					pronouns: ' '
				}
			}
		});

		const lookup = await lookUpTeachers(env, ['1000001', '1000002', '1000003']);

		expect([...lookup.known]).toEqual([
			['1000001', { preferredName: 'Jo Rivera', initials: 'JR', pronouns: 'they/them' }],
			['1000002', { preferredName: null, initials: null, pronouns: null }],
			['1000003', { preferredName: null, initials: null, pronouns: null }]
		]);
		expect(lookup.unknown).toEqual([]);
		expect(lookup.failed).toEqual([]);

		const [token, ...reads] = fake.requests;
		expect(token).toMatchObject({
			url: 'https://id.flyindycenter.com/oauth/token',
			method: 'POST'
		});
		expect(Object.fromEntries(new URLSearchParams(token.body))).toEqual({
			grant_type: 'client_credentials',
			client_id: 'training-api',
			client_secret: 'made-up-secret',
			scope: 'users:read'
		});
		expect(reads).toEqual(
			['1000001', '1000002', '1000003'].map((cid) => ({
				url: `https://id.flyindycenter.com/api/users/${cid}`,
				method: 'GET',
				authorization: 'Bearer new-token',
				body: ''
			}))
		);
	});

	it('keeps those identity does not know apart from those it could not be asked about', async () => {
		identity({
			users: {
				'1000001': { sub: '1000001', preferred_name: 'Jo', operating_initials: 'JR' },
				'1000003': 500,
				'1000004': 'down',
				'1000005': 403,
				'1000006': { error: 'not a user' }
			}
		});

		const lookup = await lookUpTeachers(env, [
			'1000001',
			'1000002',
			'1000003',
			'1000004',
			'1000005',
			'1000006'
		]);

		expect([...lookup.known.keys()]).toEqual(['1000001']);
		expect(lookup.unknown).toEqual(['1000002']);
		expect(lookup.failed).toEqual(['1000003', '1000004', '1000005', '1000006']);
	});

	it.each([
		['no secret set', { ...IDENTITY_ENV, IDENTITY_API_CLIENT_SECRET: undefined }],
		['an empty secret', { ...IDENTITY_ENV, IDENTITY_API_CLIENT_SECRET: '' }],
		['no env at all', undefined]
	])('fails for every teacher with %s, asking identity nothing', async (_, env) => {
		const fake = identity({});

		const lookup = await lookUpTeachers(env, ['1000001', '1000002']);

		expect(lookup).toEqual({ known: new Map(), unknown: [], failed: ['1000001', '1000002'] });
		expect(fake.requests).toEqual([]);
	});

	it.each([
		['refused', 401],
		['not answered', 'down' as const],
		['missing from the answer', { token_type: 'Bearer' }]
	])('fails for every teacher when the token is %s, reading none', async (_, token) => {
		const fake = identity({ token });

		const lookup = await lookUpTeachers(env, ['1000001', '1000002']);

		expect(lookup).toEqual({ known: new Map(), unknown: [], failed: ['1000001', '1000002'] });
		expect(fake.requests.map((request) => request.url)).toEqual([
			'https://id.flyindycenter.com/oauth/token'
		]);
	});

	it('asks identity nothing when there is nobody to look up', async () => {
		const fake = identity({});

		expect(await lookUpTeachers(env, [])).toEqual({ known: new Map(), unknown: [], failed: [] });
		expect(fake.requests).toEqual([]);
	});
});
