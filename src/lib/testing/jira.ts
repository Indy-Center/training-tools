/**
 * TRK, the training board in Jira, faked over `fetch`. Test-only: nothing in
 * the app imports it. Keys, fields and people are made up.
 */
import { failWith, type Failure, type FakeService } from './fetch';

export const JIRA_BASE_URL = 'https://jira.test';

/** The Worker's vars and secrets for reaching TRK. */
export const JIRA_ENV = {
	JIRA_BASE_URL,
	JIRA_PROJECT_KEY: 'TRK',
	JIRA_USER_EMAIL: 'bot@example.com',
	JIRA_API_TOKEN: 'made-up-token'
} as const;

/** TRK's statuses, by the names the board gives them. */
export const TRK_STATUSES = [
	'Waitlist',
	'In Training',
	'Rating Exam',
	'Needs CATP',
	'Audit',
	'Completed',
	'Removed',
	'Withdrawn'
] as const;

export type Transition = { id: string; name: string; to: { id: string; name: string } };

/**
 * The transitions offered by default: one to each status but the card's own,
 * named for it. A move to `TRK_STATUSES[i]` is id `11 + i`.
 */
export function defaultTransitions(status: string): Transition[] {
	return TRK_STATUSES.flatMap((name, i) =>
		name === status ? [] : [{ id: String(11 + i), name, to: { id: String(1 + i), name } }]
	);
}

/** A comment already on a card. */
export type SeededComment = { text: string; author?: string; created?: string };

/** A card as a test seeds it. `fields` are as Jira returns them (`{ value }` for a select). */
export type BoardCard = {
	status: string;
	/** Jira's timestamp; the board's `now` when left out. */
	updated?: string;
	fields?: Record<string, unknown>;
	comments?: SeededComment[];
};

/** A card as the board holds it now. */
export type CardState = {
	status: string;
	updated: string;
	fields: Record<string, unknown>;
};

/** One request the board was sent. `path` is after `/rest/api/3`, without the query. */
export type JiraCall = {
	method: string;
	path: string;
	query: URLSearchParams;
	/** The issue key a `/issue/{key}…` path names, decoded; null for any other path. */
	key: string | null;
	/** What follows the key: `''`, `/comment`, `/transitions`, `/editmeta`, `/changelog`. */
	rest: string;
	body: any;
	/** False when the board failed it (`fail()`), refused it, or doesn't hold the card. */
	accepted: boolean;
};

/** A move the board made: the card, the transition's id, and the status it went to. */
export type Move = { issue: string; id: string; to: string };

type StoredComment = { id: string; author: string; created: string; text: string };
type ChangelogEntry = {
	created: string;
	items: { field: string; fromString: string; toString: string }[];
};

type Card = {
	status: string;
	updated: string;
	fields: Record<string, unknown>;
	comments: StoredComment[];
	changelog: ChangelogEntry[];
};

/** What the board's own comments are signed with. */
export const BOARD_BOT = 'Training Bot';

function adfText(body: any): string {
	return (body?.content ?? [])
		.map((paragraph: any) => (paragraph.content ?? []).map((node: any) => node.text ?? '').join(''))
		.join('\n');
}

function adf(text: string) {
	return {
		type: 'doc',
		version: 1,
		content: text.split('\n').map((line) => ({
			type: 'paragraph',
			content: [{ type: 'text', text: line }]
		}))
	};
}

const error = (status: number, message: string) =>
	Response.json({ errorMessages: [message], errors: {} }, { status });

/**
 * TRK, holding `cards` by key. It answers what the app asks of it: an issue
 * (`GET /issue/{key}`, every field whatever `fields=` asks), a search
 * (`POST /search/jql`, every card unless `search` picks), field writes
 * (`PUT /issue/{key}`), transitions (`GET` and `POST`), comments (`GET` and
 * `POST`), edit metadata and the changelog. A key it doesn't hold is a 404.
 *
 * Every write it accepts moves the card's `updated` on by `step`, and a move
 * changes the card's status and adds to its changelog, so a read-back sees
 * both. A move to a transition not offered now is refused with a 400, as Jira
 * does. `transitions` says what is offered (default `defaultTransitions`);
 * `options` is each select field's `allowedValues` in edit metadata, ids from
 * `100` in order, and a write of `{ id }` to such a field reads back with its
 * `value`. `onCall` runs before each answer: another user acting in between.
 *
 * `fail()` makes any call fail; `refuseMoves()` refuses every move. `calls`
 * holds every request, failed ones included; `comments()`, `moves()` and
 * `writes()` only what the board accepted.
 */
export function fakeBoard(
	cards: Record<string, BoardCard> = {},
	options: {
		transitions?: Transition[] | ((card: CardState, key: string) => Transition[]);
		options?: Record<string, readonly string[]>;
		search?: (body: { jql: string; fields?: string[] }) => string[];
		now?: Date;
		step?: number;
		onCall?: (call: JiraCall) => void | Promise<void>;
	} = {}
) {
	const now = options.now ?? new Date('2026-10-01T12:00:00.000Z');
	const step = options.step ?? 60_000;
	const board = new Map<string, Card>();
	let commentIds = 10_000;

	for (const [key, card] of Object.entries(cards)) {
		const updated = card.updated ?? now.toISOString();
		board.set(key, {
			status: card.status,
			updated,
			fields: { ...card.fields },
			comments: (card.comments ?? []).map((comment) => ({
				id: String(commentIds++),
				author: comment.author ?? BOARD_BOT,
				created: comment.created ?? updated,
				text: comment.text
			})),
			changelog: []
		});
	}

	const calls: JiraCall[] = [];
	const moves: Move[] = [];
	const failures: { when: (call: JiraCall) => boolean; failure: Failure; message: string }[] = [];

	const state = (card: Card): CardState => ({
		status: card.status,
		updated: card.updated,
		fields: card.fields
	});
	const offered = (card: Card, key: string) =>
		typeof options.transitions === 'function'
			? options.transitions(state(card), key)
			: (options.transitions ?? defaultTransitions(card.status));
	const touch = (card: Card) => {
		card.updated = new Date(new Date(card.updated).getTime() + step).toISOString();
		return card.updated;
	};
	const issue = (key: string, card: Card) => ({
		key,
		fields: { ...card.fields, status: { name: card.status }, updated: card.updated }
	});

	function answer(call: JiraCall): Response {
		if (call.method === 'POST' && call.path === '/search/jql') {
			const keys = options.search ? options.search(call.body) : [...board.keys()];
			return Response.json({
				issues: keys.flatMap((key) => {
					const card = board.get(key);
					return card ? [issue(key, card)] : [];
				}),
				isLast: true
			});
		}
		if (call.key === null) {
			call.accepted = false;
			return error(404, `The fake board does not serve ${call.method} ${call.path}`);
		}
		const card = board.get(call.key);
		if (!card) {
			call.accepted = false;
			return error(404, 'Issue does not exist or you do not have permission to see it.');
		}

		const { method, rest, body } = call;
		if (rest === '' && method === 'GET') return Response.json(issue(call.key, card));
		if (rest === '' && method === 'PUT') {
			for (const [field, value] of Object.entries(body?.fields ?? {})) {
				const allowed = options.options?.[field];
				const id = (value as { id?: string } | null)?.id;
				const index = allowed && id !== undefined ? Number(id) - 100 : -1;
				card.fields[field] =
					allowed && index >= 0 && index < allowed.length ? { id, value: allowed[index] } : value;
			}
			touch(card);
			return new Response(null, { status: 204 });
		}
		if (rest === '/transitions' && method === 'GET') {
			return Response.json({ transitions: offered(card, call.key) });
		}
		if (rest === '/transitions' && method === 'POST') {
			const id = body?.transition?.id;
			const move = offered(card, call.key).find((transition) => transition.id === id);
			if (!move) {
				call.accepted = false;
				return error(400, `Transition id '${id}' is not valid for this issue.`);
			}
			const from = card.status;
			card.status = move.to.name;
			moves.push({ issue: call.key, id: move.id, to: move.to.name });
			card.changelog.push({
				created: touch(card),
				items: [{ field: 'status', fromString: from, toString: move.to.name }]
			});
			return new Response(null, { status: 204 });
		}
		if (rest === '/comment' && method === 'POST') {
			const comment = {
				id: String(commentIds++),
				author: BOARD_BOT,
				created: touch(card),
				text: adfText(body?.body)
			};
			card.comments.push(comment);
			return Response.json({ id: comment.id }, { status: 201 });
		}
		if (rest === '/comment' && method === 'GET') {
			return Response.json({
				comments: [...card.comments].reverse().map((comment) => ({
					id: comment.id,
					author: { displayName: comment.author },
					created: comment.created,
					body: adf(comment.text)
				}))
			});
		}
		if (rest === '/editmeta' && method === 'GET') {
			return Response.json({
				fields: Object.fromEntries(
					Object.entries(options.options ?? {}).map(([field, values]) => [
						field,
						{ allowedValues: values.map((value, i) => ({ id: String(100 + i), value })) }
					])
				)
			});
		}
		if (rest === '/changelog' && method === 'GET') {
			return Response.json({
				isLast: true,
				total: card.changelog.length,
				values: card.changelog
			});
		}
		call.accepted = false;
		return error(404, `The fake board does not serve ${call.method} ${call.path}`);
	}

	const fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = new URL(String(input));
		const path = url.pathname.replace(/^\/rest\/api\/3/, '');
		const [, key, rest = ''] = path.match(/^\/issue\/([^/]+)(\/.*)?$/) ?? [];
		const call: JiraCall = {
			method: init?.method ?? 'GET',
			path,
			query: url.searchParams,
			key: key === undefined ? null : decodeURIComponent(key),
			rest,
			body: typeof init?.body === 'string' ? JSON.parse(init.body) : null,
			accepted: true
		};
		calls.push(call);
		await options.onCall?.(call);

		const failing = failures.find(({ when }) => when(call));
		if (failing) {
			call.accepted = false;
			return failWith(failing.failure, { errorMessages: [failing.message], errors: {} }, init);
		}
		return answer(call);
	};

	const accepted = (key: string | undefined, rest: string, method: string) =>
		calls.filter(
			(call) =>
				call.accepted &&
				call.rest === rest &&
				call.method === method &&
				call.key !== null &&
				(key === undefined || call.key === key)
		);

	return {
		origin: JIRA_BASE_URL,
		fetch,
		calls,

		/** A card as the board holds it now; undefined for a key it doesn't hold. */
		card: (key: string): CardState | undefined => {
			const card = board.get(key);
			return card && state(card);
		},

		/** The text of each comment posted, one line per paragraph; on `key` alone when given. */
		comments: (key?: string): string[] =>
			accepted(key, '/comment', 'POST').map((call) => adfText(call.body?.body)),

		/** Each move made: the card, the transition's id, and the status it went to. */
		moves: (key?: string): Move[] =>
			moves.filter((move) => key === undefined || move.issue === key),

		/** The `fields` of each field write, in order; on `key` alone when given. */
		writes: (key?: string): Record<string, unknown>[] =>
			accepted(key, '', 'PUT').map((call) => call.body.fields),

		/**
		 * Fail every call `when` matches, from now on: with a status and
		 * `message` as Jira's `errorMessages`, or `'down'` / `'hang'`.
		 */
		fail(when: (call: JiraCall) => boolean, failure: Failure, message = 'Refused') {
			failures.push({ when, failure, message });
		},

		/** Refuse every move from now on, with a 400 and `message`, as a workflow condition does. */
		refuseMoves(message = 'Transition not allowed') {
			failures.push({
				when: (call) => call.rest === '/transitions' && call.method === 'POST',
				failure: 400,
				message
			});
		}
	} satisfies FakeService & Record<string, unknown>;
}
