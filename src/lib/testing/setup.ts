/**
 * Runs around every test (vitest's `setupFiles`), so no test file repeats it:
 * the console is quiet, and what a test stubbed, spied on or froze is put back
 * when it ends.
 *
 * `console.error`, `warn`, `log` and `info` are spies: a test asserts on one
 * with `vi.mocked(console.error)` or its own `vi.spyOn`, which returns the same
 * spy.
 */
import { afterEach, beforeEach, vi } from 'vitest';

beforeEach(() => {
	for (const method of ['error', 'warn', 'log', 'info'] as const) {
		vi.spyOn(console, method).mockImplementation(() => {});
	}
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});
