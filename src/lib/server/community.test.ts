import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BIO_TIMEOUT_MS, readBio } from './community';

/** The `COMMUNITY` binding, faked at its one method. */
function bound(getBio: (cid: string) => Promise<string | null>): Partial<Env> {
	return { COMMUNITY: { getBio } } as unknown as Partial<Env>;
}

beforeEach(() => {
	vi.spyOn(console, 'error').mockImplementation(() => {});
	vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

describe('readBio', () => {
	it("gives the member's bio, asked for by their CID", async () => {
		const getBio = vi.fn(async () => 'I teach on weeknights.\nAsk me anything.');

		expect(await readBio(bound(getBio), '1000100')).toBe(
			'I teach on weeknights.\nAsk me anything.'
		);
		expect(getBio).toHaveBeenCalledExactlyOnceWith('1000100');
	});

	it('gives null for a member with no bio, without logging', async () => {
		expect(
			await readBio(
				bound(async () => null),
				'1000100'
			)
		).toBeNull();
		expect(console.error).not.toHaveBeenCalled();
	});

	it('gives null, and logs, when the call fails', async () => {
		const bio = await readBio(
			bound(async () => {
				throw new Error('community-website is down');
			}),
			'1000100'
		);

		expect(bio).toBeNull();
		expect(console.error).toHaveBeenCalledOnce();
		expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain('1000100');
	});

	it('gives null, and logs, when it throws before answering', async () => {
		const env = {
			COMMUNITY: {
				getBio() {
					throw new Error('no such entrypoint');
				}
			}
		} as unknown as Partial<Env>;

		expect(await readBio(env, '1000100')).toBeNull();
		expect(console.error).toHaveBeenCalledOnce();
	});

	it('gives null, and logs, when there is no answer in 2 seconds', async () => {
		vi.useFakeTimers();
		const asked = readBio(
			bound(() => new Promise(() => {})),
			'1000100'
		);

		await vi.advanceTimersByTimeAsync(BIO_TIMEOUT_MS - 1);
		let settled = false;
		void asked.then(() => (settled = true));
		await vi.advanceTimersByTimeAsync(0);
		expect(settled).toBe(false);

		await vi.advanceTimersByTimeAsync(1);
		expect(await asked).toBeNull();
		expect(BIO_TIMEOUT_MS).toBe(2000);
		expect(console.error).toHaveBeenCalledOnce();
	});

	it('gives null with no binding, saying so only in the log', async () => {
		expect(await readBio({} as Partial<Env>, '1000100')).toBeNull();
		expect(await readBio(undefined, '1000100')).toBeNull();
		expect(console.warn).toHaveBeenCalled();
	});

	it('gives null for anything but text', async () => {
		expect(
			await readBio(
				bound(async () => 42 as unknown as string),
				'1000100'
			)
		).toBeNull();
	});
});
