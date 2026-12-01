import { NOTIFY_CHANNELS } from '$lib/config';
import type { DirectNotice, Notice } from './index';
import type { ChannelSend, DirectEnqueue, Message } from '@indy-center/indy-larry-worker';

/**
 * A notice as a message for Larry to post.
 *
 * Pure, so the size limits and the mention guard are tested.
 */

/** Discord's embed limits. Past these the whole message is rejected. */
const LIMITS = { title: 256, description: 4096, fieldName: 256, fieldValue: 1024, fields: 25 };

const COLORS = { info: 0x0284c7 /* sky-600 */, warning: 0xea580c /* orange-600 */ };

function clip(text: string, max: number): string {
	const value = text.trim() || '—';
	return value.length <= max ? value : `${value.slice(0, max - 1)}…`;
}

export function buildMessage(notice: Notice, now: Date): ChannelSend {
	return {
		channel: NOTIFY_CHANNELS[notice.audience],
		// Larry mentions these people's accounts, and nothing else in the message
		// pings. Fields carry text people typed — availability is free text — so
		// "@everyone" or a pasted mention in it must stay words.
		mentionCids: notice.mention ?? [],
		embeds: [embed(notice, now)],
		// Left out, not empty, when there are none: on an edit that keeps the
		// buttons the message already has.
		...(notice.buttons?.length ? { buttons: notice.buttons } : {})
	};
}

function embed(notice: DirectNotice, now: Date): NonNullable<Message['embeds']>[number] {
	return {
		title: clip(notice.title, LIMITS.title),
		description: clip(notice.summary, LIMITS.description),
		url: notice.link,
		color: COLORS[notice.tone ?? 'info'],
		fields: (notice.fields ?? []).slice(0, LIMITS.fields).map((field) => ({
			name: clip(field.label, LIMITS.fieldName),
			value: clip(field.value, LIMITS.fieldValue),
			inline: false
		})),
		timestamp: now.toISOString()
	};
}

/** A notice as a private message to one person, by CID. It can ping nobody. */
export function buildDirectMessage(cid: string, notice: DirectNotice, now: Date): DirectEnqueue {
	return { cid, allowedMentions: { parse: [] }, embeds: [embed(notice, now)] };
}
