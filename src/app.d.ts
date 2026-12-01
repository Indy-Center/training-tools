import type { Database } from '$lib/server/db';
import type { Session } from '$lib/user';
import type { IdentityReads } from '$lib/server/teachers/initials';
import type { LarryBinding } from '@indy-center/indy-larry-worker';

declare global {
	/**
	 * Secrets. `wrangler types` generates Env from the `vars` block in
	 * wrangler.jsonc and from a local `.dev.vars`, so secrets are invisible to it
	 * on a clean checkout — and CI has no `.dev.vars` at all. Declaring them here
	 * keeps `npm run check` honest in CI as well as locally.
	 *
	 * Optional, because the app runs without them: enrollments save to D1 and the
	 * cron files them once credentials exist.
	 */
	interface Env {
		JIRA_USER_EMAIL?: string;
		JIRA_API_TOKEN?: string;
		/** Shared with the TRK webhook in Jira; signs each delivery. */
		JIRA_WEBHOOK_SECRET?: string;
		/**
		 * ZID's VATUSA facility API key: assigns the written rating courses and
		 * reads exam transcripts. Without it those two are skipped and staff do
		 * them by hand; nothing else needs it.
		 */
		VATUSA_API_KEY?: string;
		/**
		 * Reads training content from the CMS (payload); the same value as
		 * payload's own `TRAINING_API_TOKEN`. Without it `/teach` shows no
		 * teacher resources.
		 */
		TRAINING_API_TOKEN?: string;
		/**
		 * The secret of identity's `training-api` client, which reads other
		 * members. Without it every teacher lookup fails; signing in needs none.
		 */
		IDENTITY_API_CLIENT_SECRET?: string;
	}

	namespace App {
		interface Locals {
			db: Database;
			session: Session | null;
			/** This request's reads of identity, once something has asked: `requestReads()`. */
			identityReads?: IdentityReads;
		}

		/** What every page's `page.data` has: the root layout's load returns it. */
		interface PageData {
			roles?: string[];
		}

		interface Platform {
			// `wrangler types` only knows LARRY as a bare Fetcher, so we replace it
			// with the typed RPC binding. Optional, because `vite dev` may run
			// without a live binding.
			env: Omit<Cloudflare.Env, 'LARRY'> & {
				LARRY?: LarryBinding;
			};
			cf: CfProperties;
			ctx: ExecutionContext;
		}
	}
}

export {};
