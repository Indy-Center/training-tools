/**
 * larry, faked at the `LARRY` binding. Test-only: nothing in the app imports
 * it. The methods are larry 2.x's (`@indy-center/indy-larry-worker`), as far
 * as this app calls them.
 */
import type {
	ChannelEdit,
	ChannelSend,
	DirectEnqueue,
	DirectEnqueueResult,
	GroupPost,
	GroupPostResult,
	LarryBinding,
	MessageRef,
	Sent,
	SyncMembersResult
} from '@indy-center/indy-larry-worker';

export type LarryMethod =
	| 'send'
	| 'enqueue'
	| 'enqueueDirect'
	| 'editMessage'
	| 'enqueueEdit'
	| 'deleteMessage'
	| 'enqueueDelete'
	| 'postToGroup'
	| 'syncMembers';

/** One call larry was handed, refused ones included. */
export type LarryCall = { method: LarryMethod; request: unknown; refused: boolean };

/**
 * larry, recording what it is told. Channel messages (`send`, `enqueue`) go in
 * `channel`, direct messages in `direct`, group posts in `groups`, edits
 * (`editMessage`, `enqueueEdit`) in `edits`, deletes in `deletes`, and each
 * `syncMembers` call's CIDs in `synced`: only what it accepted. `calls` holds
 * every call, refused ones too.
 *
 * Its answers: `enqueueDirect` is `'queued'`, or `'no-account'` for a CID in
 * `noAccount` (recording nothing); `postToGroup` answers each of
 * `groupAnswers` in turn, then `'posted'` (`'no-room'` and `'not-live'` record
 * nothing); `send` answers a new message id, `m1` on; `syncMembers` queues every
 * CID but those in `declined`, which it declines with the reason given.
 *
 * `refuse(method, when?, message?)` makes a method throw from then on, for
 * every call or those `when` picks, as larry does when Discord or identity
 * refuses. `binding` goes in `env.LARRY`.
 */
export function fakeLarry(
	options: {
		noAccount?: string[];
		groupAnswers?: GroupPostResult[];
		declined?: Record<number, string>;
	} = {}
) {
	const channel: ChannelSend[] = [];
	const direct: DirectEnqueue[] = [];
	const groups: GroupPost[] = [];
	const edits: ChannelEdit[] = [];
	const deletes: MessageRef[] = [];
	const synced: number[][] = [];
	const calls: LarryCall[] = [];
	const refusals: { method: LarryMethod; when: (request: any) => boolean; message: string }[] = [];
	const groupAnswers = [...(options.groupAnswers ?? [])];
	let messages = 0;

	/** Record the call, and throw if a refusal matches it. */
	function take(method: LarryMethod, request: unknown) {
		const refusal = refusals.find((r) => r.method === method && r.when(request));
		calls.push({ method, request, refused: Boolean(refusal) });
		if (refusal) throw new Error(refusal.message);
	}

	const sent = (request: { channel: string }): Sent => ({
		channelId: `channel-${request.channel}`,
		messageId: `m${++messages}`
	});

	const larry = {
		async send(request: ChannelSend): Promise<Sent> {
			take('send', request);
			channel.push(request);
			return sent(request);
		},
		async enqueue(request: ChannelSend): Promise<void> {
			take('enqueue', request);
			channel.push(request);
		},
		async enqueueDirect(request: DirectEnqueue): Promise<DirectEnqueueResult> {
			take('enqueueDirect', request);
			if (request.cid !== undefined && options.noAccount?.includes(request.cid)) {
				return 'no-account';
			}
			direct.push(request);
			return 'queued';
		},
		async editMessage(request: ChannelEdit): Promise<Sent> {
			take('editMessage', request);
			edits.push(request);
			return { channelId: `channel-${request.channel}`, messageId: request.messageId };
		},
		async enqueueEdit(request: ChannelEdit): Promise<void> {
			take('enqueueEdit', request);
			edits.push(request);
		},
		async deleteMessage(request: MessageRef): Promise<void> {
			take('deleteMessage', request);
			deletes.push(request);
		},
		async enqueueDelete(request: MessageRef): Promise<void> {
			take('enqueueDelete', request);
			deletes.push(request);
		},
		async postToGroup(request: GroupPost): Promise<GroupPostResult> {
			take('postToGroup', request);
			const answer = groupAnswers.shift() ?? 'posted';
			if (answer === 'posted') groups.push(request);
			return answer;
		},
		async syncMembers(cids: number[]): Promise<SyncMembersResult> {
			take('syncMembers', cids);
			synced.push(cids);
			return cids.map((cid) => {
				const reason = options.declined?.[cid];
				return reason === undefined
					? { cid, queued: true as const }
					: { cid, queued: false as const, reason };
			});
		}
	};

	return {
		/** For `env.LARRY`. */
		binding: larry as unknown as LarryBinding,
		channel,
		direct,
		groups,
		edits,
		deletes,
		synced,
		calls,

		/** The first embed of each channel message, the shape notices use. */
		notices: () => channel.map((message) => message.embeds?.[0]),

		/** Make `method` throw `message` from now on, for every call or those `when` picks. */
		refuse(
			method: LarryMethod,
			when: (request: any) => boolean = () => true,
			message = 'larry refused'
		) {
			refusals.push({ method, when, message });
		}
	};
}
