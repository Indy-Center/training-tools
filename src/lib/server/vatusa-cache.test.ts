import { afterEach, describe, expect, it, vi } from 'vitest';
import { fakeCache } from '$lib/testing/cache';
import { readThroughCache } from './vatusa-cache';

afterEach(() => vi.restoreAllMocks());

const AT = new Date('2026-11-20T18:00:00Z');
const minutes = (n: number) => new Date(AT.getTime() + n * 60_000);

describe('readThroughCache', () => {
	it('asks VATUSA once for two reads within 15 minutes, again after', async () => {
		const { cache } = fakeCache();
		let asked = 0;
		const read = async () => ({ answer: ++asked });

		expect(await readThroughCache('/v2/x', read, { cache, now: AT })).toEqual({ answer: 1 });
		expect(await readThroughCache('/v2/x', read, { cache, now: minutes(14) })).toEqual({
			answer: 1
		});
		expect(await readThroughCache('/v2/x', read, { cache, now: minutes(16) })).toEqual({
			answer: 2
		});
		expect(asked).toBe(2);
	});

	it('keeps each address apart', async () => {
		const { cache } = fakeCache();
		let asked = 0;
		const read = async () => ++asked;

		await readThroughCache('/v2/a', read, { cache, now: AT });
		await readThroughCache('/v2/b', read, { cache, now: AT });
		expect(asked).toBe(2);
	});

	it('makes one request for two reads at once, and both get its answer', async () => {
		let asked = 0;
		let answer!: (value: string) => void;
		const read = () => {
			asked++;
			return new Promise<string>((resolve) => (answer = resolve));
		};

		const first = readThroughCache('/v2/x', read, { cache: null, now: AT });
		const second = readThroughCache('/v2/x', read, { cache: null, now: AT });
		answer('records');

		expect(await Promise.all([first, second])).toEqual(['records', 'records']);
		expect(asked).toBe(1);
	});

	it('asks again once the request in flight has finished', async () => {
		let asked = 0;
		const read = async () => ++asked;

		await readThroughCache('/v2/x', read, { cache: null, now: AT });
		await readThroughCache('/v2/x', read, { cache: null, now: AT });
		expect(asked).toBe(2);
	});

	it('gives the cached copy when VATUSA refuses and one is kept', async () => {
		const { cache } = fakeCache();
		await readThroughCache('/v2/x', async () => 'kept', { cache, now: AT });

		const refused = async () => {
			throw new Error('VATUSA refused');
		};
		expect(await readThroughCache('/v2/x', refused, { cache, now: minutes(30) })).toBe('kept');
	});

	it('throws the refusal when no copy is kept', async () => {
		const { cache } = fakeCache();
		const refused = async () => {
			throw new Error('VATUSA refused');
		};
		await expect(readThroughCache('/v2/x', refused, { cache, now: AT })).rejects.toThrow(
			'VATUSA refused'
		);
	});

	it('logs each request to VATUSA by its path, and not one answered from the cache', async () => {
		const log = vi.spyOn(console, 'info').mockImplementation(() => {});
		const { cache } = fakeCache();

		await readThroughCache('/v2/x', async () => 'secret body', { cache, now: AT });
		await readThroughCache('/v2/x', async () => 'secret body', { cache, now: minutes(1) });

		expect(log.mock.calls).toEqual([['VATUSA: GET /v2/x']]);
	});
});
