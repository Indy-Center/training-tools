import { invalidateAll } from '$app/navigation';
import type { SubmitFunction } from '@sveltejs/kit';

/**
 * How every form on the sheet posts: the sheet waits while one is working,
 * the page reloads after (a refused step can still have changed what is on
 * the card, and `update()` only reloads on success), and a refusal brings the
 * page back to the top, where the sheet's banner says why.
 *
 * `ask` runs first, for a step that is confirmed: false cancels it.
 */
export function posting(
	setBusy: (busy: boolean) => void,
	{ ask, after }: { ask?: () => Promise<boolean>; after?: () => void } = {}
): SubmitFunction {
	return async ({ cancel }) => {
		if (ask && !(await ask())) return cancel();
		setBusy(true);
		return async ({ result, update }) => {
			await update();
			if (result.type !== 'success') await invalidateAll();
			if (result.type === 'failure') window.scrollTo({ top: 0 });
			after?.();
			setBusy(false);
		};
	};
}
