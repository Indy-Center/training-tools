/**
 * Lists the teachers whose operating initials here (`teachers.initials`) are
 * not what identity holds: a different pair, a member identity doesn't know,
 * or none there. Run it before the migration that drops the column is
 * deployed, and fix each teacher it lists in identity or on their profile:
 * afterwards identity's initials are the only ones.
 *
 *     npx wrangler login                                  # once
 *     IDENTITY_API_CLIENT_SECRET=... npm run initials:compare
 *
 * Needs a Cloudflare login on account `afd63515948c9b2188ce14ef1504b2c1` with
 * read access to D1 (`wrangler login`, or `CLOUDFLARE_API_TOKEN` with D1 read),
 * and the secret of identity's `training-api` client in
 * `IDENTITY_API_CLIENT_SECRET`. Identity's address and the client's id are read
 * from `wrangler.jsonc`; `PUBLIC_IDENTITY_URL` and `IDENTITY_API_CLIENT_ID` in
 * the environment replace them.
 *
 * **Read-only.** It runs one SELECT through `wrangler d1 execute --remote
 * --command` and refuses any other statement, and reads each teacher from
 * identity with `lookUpTeachers()`, the lookup the app itself uses: one token
 * and a `GET /api/users/{cid}` each. It writes nothing anywhere, and prints
 * CIDs and initials, never names. It exits 1 when there is something to fix.
 *
 * Run through `vite-node` (the `initials:compare` script), so it can import the
 * app's own lookup; the comparison is `src/lib/initials-comparison.ts`.
 *
 * `--local` reads local D1 state instead (with `--persist-to <dir>`, that
 * directory's), for trying it out on a database that still has the column.
 *
 * Delete this, `src/lib/server/teachers/compare-initials.ts`,
 * `src/lib/initials-comparison.ts` and the npm script once the column has gone
 * from production.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { formatInitialsComparison, initialsAgree } from '../src/lib/initials-comparison';
import {
	readInitialsComparison,
	type KeptInitialsRow
} from '../src/lib/server/teachers/compare-initials';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const local = args.includes('--local');
const persistIndex = args.indexOf('--persist-to');

function select(sql: string): KeptInitialsRow[] {
	if (!/^\s*SELECT\b/i.test(sql) || sql.includes(';')) {
		throw new Error(`Refusing to run anything but a single SELECT: ${sql}`);
	}
	const output = execFileSync(
		join(root, 'node_modules', '.bin', 'wrangler'),
		[
			'd1',
			'execute',
			'training-db',
			local ? '--local' : '--remote',
			...(local && persistIndex >= 0 ? ['--persist-to', args[persistIndex + 1]] : []),
			'--json',
			'--config',
			join(root, 'wrangler.jsonc'),
			'--command',
			sql
		],
		{ encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], maxBuffer: 64 * 1024 * 1024 }
	);
	const [result] = JSON.parse(output) as { results: KeptInitialsRow[]; success: boolean }[];
	if (!result?.success) throw new Error(`Query on training-db did not succeed: ${sql}`);
	return result.results;
}

/** A `vars` value from wrangler.jsonc, read as text: the file has comments. */
function wranglerVar(name: string): string | undefined {
	const config = readFileSync(join(root, 'wrangler.jsonc'), 'utf8');
	return config.match(new RegExp(`"${name}"\\s*:\\s*"([^"]*)"`))?.[1];
}

const env = {
	PUBLIC_IDENTITY_URL: process.env.PUBLIC_IDENTITY_URL || wranglerVar('PUBLIC_IDENTITY_URL'),
	IDENTITY_API_CLIENT_ID:
		process.env.IDENTITY_API_CLIENT_ID || wranglerVar('IDENTITY_API_CLIENT_ID'),
	IDENTITY_API_CLIENT_SECRET: process.env.IDENTITY_API_CLIENT_SECRET
} as Partial<Env>;
if (!env.IDENTITY_API_CLIENT_SECRET) {
	throw new Error("Set IDENTITY_API_CLIENT_SECRET to the secret of identity's training-api client");
}

const comparison = await readInitialsComparison(env, select);
process.stdout.write(formatInitialsComparison(comparison));
process.exitCode = initialsAgree(comparison) ? 0 : 1;
