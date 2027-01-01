/**
 * What the tests of the roster removals job share (`roster-removals.test.ts`,
 * `roster-restores.test.ts`): the shared fakes, read back in the shapes those
 * tests assert on. Test-only: nothing in the app imports it. The people are
 * made up.
 */
import { vi } from 'vitest';
import type { ChannelSend } from '@indy-center/indy-larry-worker';
import type { Database } from '$lib/server/db';
import { rosterMembersTable, type InsertRosterMember } from '$lib/db/schema/roster';
import type { VatusaRosterMember } from '$lib/types/vatusa';
import { routeFetch } from '$lib/testing/fetch';
import { IDENTITY_ENV, identityBeside, usersWithInitials, type Reply } from '$lib/testing/identity';
import { fakeBoard, JIRA_ENV, type BoardCard } from '$lib/testing/jira';
import { fakeLarry } from '$lib/testing/larry';

/** Identity's answers: the two teachers these tests add, with initials no seeded teacher holds. */
export const users = usersWithInitials({ '2000001': 'QX', '2000002': 'QZ' });

/** Identity alone behind `fetch`, anything else answering 500: until `rosterBoard()` adds TRK. */
export function identityAlone(given: Record<string, Reply> = users) {
	vi.stubGlobal(
		'fetch',
		identityBeside(() => new Response(null, { status: 500 }), { users: given }).fetch
	);
}

/** A home controller on the roster mirror. */
export async function addMember(
	db: Database,
	overrides: Partial<InsertRosterMember> & { cid: string }
) {
	await db.insert(rosterMembersTable).values({
		firstName: 'Jo',
		lastName: 'Rivera',
		rating: 3,
		ratingShort: 'S2',
		membership: 'home',
		facility: 'ZID',
		data: {} as VatusaRosterMember,
		...overrides
	});
}

/**
 * TRK holding `cards`, beside identity answering `users`, behind `fetch`.
 * `comments()` is each comment with its card, by card; `edits()` each field
 * write; `moves()` each move asked for.
 */
export function rosterBoard(
	cards: Record<string, BoardCard>,
	options: Pick<NonNullable<Parameters<typeof fakeBoard>[1]>, 'transitions' | 'now'> & {
		users?: Record<string, Reply>;
	}
) {
	const trk = fakeBoard(cards, { transitions: options.transitions, now: options.now });
	vi.stubGlobal('fetch', identityBeside(routeFetch(trk), { users: options.users ?? users }).fetch);
	return {
		trk,
		calls: trk.calls,
		comments: () =>
			Object.keys(cards).flatMap((issue) => trk.comments(issue).map((text) => ({ issue, text }))),
		edits: () =>
			trk.calls
				.filter((call) => call.method === 'PUT')
				.map((call) => ({ issue: call.key, fields: call.body.fields as Record<string, unknown> })),
		moves: () => trk.calls.filter((call) => call.rest === '/transitions' && call.method === 'POST')
	};
}

/** A notice's embed, as these tests read it. */
export type Notice = {
	title: string;
	description: string;
	fields: { name: string; value: string }[];
};

/**
 * larry, with the env that reaches it, TRK and identity. CIDs in `noAccount`
 * have no Discord account, and a message to one in `refuse` throws.
 * `channel()` is the embed of each notice queued, `direct()` each private
 * message with its CID, `posted()` the title of each message sent at once.
 */
export function rosterLarry({
	noAccount = [],
	refuse = []
}: { noAccount?: string[]; refuse?: string[] } = {}) {
	const larry = fakeLarry({ noAccount });
	larry.refuse('enqueueDirect', (message) => refuse.includes(message.cid), 'identity is down');
	const env = { ...JIRA_ENV, ...IDENTITY_ENV, LARRY: larry.binding } as unknown as Partial<Env>;
	const embeds = (method: 'enqueue' | 'send') =>
		larry.calls
			.filter((call) => call.method === method && !call.refused)
			.map((call) => (call.request as ChannelSend).embeds![0] as Notice);
	return {
		env,
		channel: () => embeds('enqueue'),
		direct: () =>
			larry.direct.map((message) => ({
				cid: message.cid as string,
				...(message.embeds![0] as Notice)
			})),
		posted: () => embeds('send').map((embed) => embed.title)
	};
}

/** The `Not told` field of each notice: who could not be messaged, and why. */
export const notTold = (channel: Notice[]) =>
	channel.map((notice) => notice.fields.find((field) => field.name === 'Not told')?.value);
