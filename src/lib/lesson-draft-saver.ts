/**
 * Saving a lesson's draft from its page as the teacher works: each change
 * goes to the server within `delay`, one save at a time, with a copy kept in
 * the browser until the server has it. A save that fails is tried again
 * every `retry` until it goes; one refused as stale (another tab saved
 * first) stops saving for good, as the page then asks for a reload.
 */
import type { BrowserCopy, DraftContent } from './lesson-draft';

/** What the page says: Saved, Saving, Not saved: trying again, or the stale message. */
export type SaveState = 'saved' | 'saving' | 'retrying' | 'stale';

/** What a save came to: the draft's new revision, refused as stale, or failed (to try again). */
export type SendResult = { revision: number } | 'stale' | 'failed';

/** Where the browser's copy is kept: `localStorage` on the page. */
export type CopyStore = { write(copy: BrowserCopy): void; clear(): void };

/** A change reaches the server within two seconds. */
export const SAVE_DELAY_MS = 500;
export const RETRY_MS = 5000;

export class DraftSaver {
	#revision: number;
	#latest: DraftContent | null = null;
	#sending = false;
	#timer: ReturnType<typeof setTimeout> | null = null;
	#state: SaveState = 'saved';
	/** Those waiting on `settle()`. */
	#waiting: (() => void)[] = [];

	constructor(
		private readonly options: {
			revision: number;
			send: (content: DraftContent, revision: number) => Promise<SendResult>;
			copy: CopyStore;
			onState: (state: SaveState) => void;
			delay?: number;
			retry?: number;
		}
	) {
		this.#revision = options.revision;
	}

	get state(): SaveState {
		return this.#state;
	}

	/** Whether a change is still waiting for the server: `state` stays `saved` until its save starts. */
	get pending(): boolean {
		return this.#latest !== null;
	}

	/** The teacher changed something: keep a copy, and save it soon. */
	change(content: DraftContent): void {
		if (this.#state === 'stale') return;
		this.#latest = content;
		this.options.copy.write({ revision: this.#revision, content });
		this.#schedule(this.options.delay ?? SAVE_DELAY_MS);
	}

	/**
	 * Done once the server has every change, or saving has stopped as stale.
	 * What is waiting goes now instead of after the delay; a save that fails is
	 * waited through until one goes.
	 */
	settle(): Promise<void> {
		if (!this.#latest) return Promise.resolve();
		// While retrying, the next try keeps its time.
		if (!this.#sending && this.#state !== 'retrying') this.#schedule(0);
		return new Promise((resolve) => this.#waiting.push(resolve));
	}

	/** Nothing is waiting any more. */
	#settled() {
		this.#latest = null;
		this.options.copy.clear();
		for (const resolve of this.#waiting.splice(0)) resolve();
	}

	#set(state: SaveState) {
		this.#state = state;
		this.options.onState(state);
	}

	#schedule(ms: number) {
		if (this.#timer) clearTimeout(this.#timer);
		this.#timer = setTimeout(() => {
			this.#timer = null;
			void this.#send();
		}, ms);
	}

	async #send() {
		// One save at a time: a change made meanwhile goes when this one is back.
		if (this.#sending || !this.#latest || this.#state === 'stale') return;
		const content = this.#latest;
		this.#sending = true;
		if (this.#state !== 'retrying') this.#set('saving');
		let result: SendResult;
		try {
			result = await this.options.send(content, this.#revision);
		} catch {
			result = 'failed';
		}
		this.#sending = false;

		if (result === 'stale') {
			if (this.#timer) clearTimeout(this.#timer);
			this.#timer = null;
			this.#set('stale');
			this.#settled();
			return;
		}
		if (result === 'failed') {
			this.#set('retrying');
			this.#schedule(this.options.retry ?? RETRY_MS);
			return;
		}

		this.#revision = result.revision;
		if (this.#latest === content) {
			this.#set('saved');
			this.#settled();
		} else {
			// Changed while it was saving: the copy now builds on the new revision.
			this.options.copy.write({ revision: this.#revision, content: this.#latest! });
			this.#schedule(0);
		}
	}
}
