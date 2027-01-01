import { describe, expect, it } from 'vitest';
import { inTurn } from './turns';

const RUN = new Date('2026-11-10T16:10:00Z');
const after = (runs: number) => new Date(RUN.getTime() + runs * 10 * 60_000);
const queue = (length: number) => Array.from({ length }, (_, n) => n);

describe('inTurn', () => {
	it('leaves a queue of no more than a run takes in its order', () => {
		expect(inTurn(queue(10), RUN, 10)).toEqual(queue(10));
		expect(inTurn([], RUN, 10)).toEqual([]);
	});

	it('keeps every row, starting somewhere else', () => {
		const turned = inTurn(queue(25), RUN, 10);

		expect([...turned].sort((a, b) => a - b)).toEqual(queue(25));
	});

	it('starts each run where the last stopped, so every row is among a run’s first ten in turn', () => {
		const taken = new Set<number>();
		for (let run = 0; run < 3; run++) {
			for (const row of inTurn(queue(25), after(run), 10).slice(0, 10)) taken.add(row);
		}

		expect(taken.size).toBe(25);
	});

	it('takes the same rows when asked twice in one run', () => {
		expect(inTurn(queue(25), RUN, 10)).toEqual(
			inTurn(queue(25), new Date(RUN.getTime() + 5_000), 10)
		);
	});
});
