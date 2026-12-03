import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DraftSaver, type SendResult } from './lesson-draft-saver';
import type { BrowserCopy, DraftContent } from './lesson-draft';

/** A saver over a fake server whose answers the test gives, one per save. */
function setup(answers: (SendResult | Error)[]) {
	const sent: { content: DraftContent; revision: number }[] = [];
	const states: string[] = [];
	let copy: BrowserCopy | null = null;
	const saver = new DraftSaver({
		revision: 4,
		send: async (content, revision) => {
			sent.push({ content, revision });
			const answer = answers.shift() ?? 'failed';
			if (answer instanceof Error) throw answer;
			return answer;
		},
		copy: { write: (c) => (copy = c), clear: () => (copy = null) },
		onState: (state) => states.push(state)
	});
	return { saver, sent, states, copy: () => copy };
}

const ticks = (...ids: string[]): DraftContent => ({
	outline: Object.fromEntries(ids.map((id) => [id, true as const])),
	grades: { marks: {}, reasons: {}, comments: {} }
});

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('DraftSaver', () => {
	it('keeps a copy at once and saves within two seconds, then clears the copy', async () => {
		const { saver, sent, states, copy } = setup([{ revision: 5 }]);

		saver.change(ticks('a'));
		expect(copy()).toEqual({ revision: 4, content: ticks('a') });
		await vi.advanceTimersByTimeAsync(2000);

		expect(sent).toEqual([{ content: ticks('a'), revision: 4 }]);
		expect(states).toEqual(['saving', 'saved']);
		expect(copy()).toBeNull();
	});

	it('says a change is waiting from the moment it is made until the server has it', async () => {
		const { saver } = setup([{ revision: 5 }]);
		expect(saver.pending).toBe(false);

		saver.change(ticks('a'));
		expect(saver.pending).toBe(true);
		expect(saver.state).toBe('saved');

		await vi.advanceTimersByTimeAsync(2000);
		expect(saver.pending).toBe(false);
	});

	it('sends a burst of changes as one save, the last', async () => {
		const { saver, sent } = setup([{ revision: 5 }]);

		saver.change(ticks('a'));
		saver.change(ticks('a', 'b'));
		await vi.advanceTimersByTimeAsync(2000);

		expect(sent).toEqual([{ content: ticks('a', 'b'), revision: 4 }]);
	});

	it('saves from the new revision after each save', async () => {
		const { saver, sent } = setup([{ revision: 5 }, { revision: 6 }]);

		saver.change(ticks('a'));
		await vi.advanceTimersByTimeAsync(2000);
		saver.change(ticks('b'));
		await vi.advanceTimersByTimeAsync(2000);

		expect(sent.map((s) => s.revision)).toEqual([4, 5]);
	});

	it('keeps the copy and tries again while saves fail, until one goes', async () => {
		const { saver, sent, states, copy } = setup(['failed', new Error('offline'), { revision: 5 }]);

		saver.change(ticks('a'));
		await vi.advanceTimersByTimeAsync(2000);
		expect(states).toEqual(['saving', 'retrying']);
		expect(copy()).toEqual({ revision: 4, content: ticks('a') });

		await vi.advanceTimersByTimeAsync(10_000);

		expect(sent).toHaveLength(3);
		expect(states).toEqual(['saving', 'retrying', 'retrying', 'saved']);
		expect(copy()).toBeNull();
	});

	it('stops saving once refused as stale', async () => {
		const { saver, sent, states, copy } = setup(['stale']);

		saver.change(ticks('a'));
		await vi.advanceTimersByTimeAsync(2000);
		saver.change(ticks('b'));
		await vi.advanceTimersByTimeAsync(10_000);

		expect(sent).toHaveLength(1);
		expect(states).toEqual(['saving', 'stale']);
		expect(saver.state).toBe('stale');
		expect(copy()).toBeNull();
	});

	it('saves a change made during a save once that one is back', async () => {
		let release: (r: SendResult) => void = () => {};
		const sent: DraftContent[] = [];
		const saver = new DraftSaver({
			revision: 4,
			send: (content) => {
				sent.push(content);
				return sent.length === 1
					? new Promise((resolve) => (release = resolve))
					: Promise.resolve({ revision: 6 });
			},
			copy: { write: () => {}, clear: () => {} },
			onState: () => {}
		});

		saver.change(ticks('a'));
		await vi.advanceTimersByTimeAsync(600);
		saver.change(ticks('a', 'b'));
		await vi.advanceTimersByTimeAsync(600);
		expect(sent).toHaveLength(1);

		release({ revision: 5 });
		await vi.advanceTimersByTimeAsync(600);

		expect(sent).toEqual([ticks('a'), ticks('a', 'b')]);
		expect(saver.state).toBe('saved');
	});

	describe('settle', () => {
		/** Whether `promise` has resolved, without waiting on a timer. */
		async function settled(promise: Promise<void>) {
			let done = false;
			void promise.then(() => (done = true));
			await vi.advanceTimersByTimeAsync(0);
			return done;
		}

		it('is done at once with nothing waiting', async () => {
			const { saver, sent } = setup([]);
			expect(await settled(saver.settle())).toBe(true);
			expect(sent).toEqual([]);
		});

		it('sends a change just made without waiting out the delay, and is done once the server has it', async () => {
			const { saver, sent } = setup([{ revision: 5 }]);

			saver.change(ticks('a'));
			const done = saver.settle();
			await vi.advanceTimersByTimeAsync(0);
			await done;

			expect(sent).toEqual([{ content: ticks('a'), revision: 4 }]);
			expect(saver.pending).toBe(false);
		});

		it('waits for a change made during a save as well', async () => {
			let release: (r: SendResult) => void = () => {};
			const sent: DraftContent[] = [];
			const saver = new DraftSaver({
				revision: 4,
				send: (content) => {
					sent.push(content);
					return sent.length === 1
						? new Promise((resolve) => (release = resolve))
						: Promise.resolve({ revision: 6 });
				},
				copy: { write: () => {}, clear: () => {} },
				onState: () => {}
			});

			saver.change(ticks('a'));
			await vi.advanceTimersByTimeAsync(600);
			saver.change(ticks('a', 'b'));
			const done = saver.settle();
			expect(await settled(done)).toBe(false);

			release({ revision: 5 });
			expect(await settled(done)).toBe(true);
			expect(sent).toEqual([ticks('a'), ticks('a', 'b')]);
		});

		it('waits through saves that fail, until one goes', async () => {
			const { saver, sent } = setup(['failed', { revision: 5 }]);

			saver.change(ticks('a'));
			const done = saver.settle();
			expect(await settled(done)).toBe(false);
			expect(saver.state).toBe('retrying');

			await vi.advanceTimersByTimeAsync(5000);
			expect(await settled(done)).toBe(true);
			expect(sent).toHaveLength(2);
		});

		it('is done when the save is refused as stale', async () => {
			const { saver } = setup(['stale']);

			saver.change(ticks('a'));
			expect(await settled(saver.settle())).toBe(true);
			expect(saver.state).toBe('stale');
		});
	});
});
