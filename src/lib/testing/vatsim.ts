/**
 * VATSIM's member API, faked over `fetch`. Test-only: nothing in the app
 * imports it. Members and callsigns are made up; the answers follow VATSIM's
 * API as the app meets it.
 */
import { failWith, type Failure, type FakeService } from './fetch';

export const VATSIM_URL = 'https://api.vatsim.net';

/** A finished ATC session, as a test gives it: ISO instants. */
export type FakeAtcSession = { callsign: string; start: string; end: string | null };

export type VatsimRead = 'status' | 'atc' | 'other';
export type VatsimCall = { read: VatsimRead; cid: string | null; url: string };

/**
 * VATSIM for the members given, by CID: `connected` is the callsign each is
 * connected under now (`/v2/members/{cid}/status`, a 404 for anyone else, as
 * VATSIM answers for a member who is offline), and `sessions` their finished
 * ATC sessions, newest first (`/v2/members/{cid}/atc`, honouring `limit` and
 * `offset`). `fail(failure, when?)` makes every read (or those `when` picks)
 * fail from then on; `calls` holds every request.
 */
export function fakeVatsim(
	options: {
		connected?: Record<string, string>;
		sessions?: Record<string, FakeAtcSession[]>;
	} = {}
) {
	const calls: VatsimCall[] = [];
	let failures: { when: (call: VatsimCall) => boolean; failure: Failure }[] = [];

	const fetch: FakeService['fetch'] = async (input, init) => {
		const url = new URL(String(input));
		const match = /^\/v2\/members\/([^/]+)\/(status|atc)$/.exec(url.pathname);
		const call: VatsimCall = {
			read: (match?.[2] as VatsimRead | undefined) ?? 'other',
			cid: match?.[1] ?? null,
			url: String(input)
		};
		calls.push(call);

		const failing = failures.find(({ when }) => when(call));
		if (failing) return failWith(failing.failure, { detail: 'Made to fail.' }, init);
		if (!match) return Response.json({ detail: 'Not Found.' }, { status: 404 });

		const cid = match[1];
		if (match[2] === 'status') {
			const callsign = options.connected?.[cid];
			if (!callsign) return Response.json({ detail: 'Not Found.' }, { status: 404 });
			return Response.json({
				id: 1,
				callsign,
				start: '2026-01-01T00:00:00Z',
				server: 'MADE-UP',
				rating: 2
			});
		}

		const sessions = options.sessions?.[cid] ?? [];
		const offset = Number(url.searchParams.get('offset') ?? 0);
		const limit = Number(url.searchParams.get('limit') ?? 100);
		return Response.json({
			count: sessions.length,
			items: sessions.slice(offset, offset + limit).map((session, i) => ({
				connection_id: {
					id: offset + i + 1,
					vatsim_id: cid,
					type: 2,
					rating: 2,
					server: 'MADE-UP',
					...session
				},
				aircrafttracked: 0,
				handoffsinitiated: 0
			}))
		});
	};

	return {
		origin: VATSIM_URL,
		fetch,
		calls,
		fail(failure: Failure, when: (call: VatsimCall) => boolean = () => true) {
			failures = [...failures, { when, failure }];
		}
	};
}
