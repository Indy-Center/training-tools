import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	notify,
	notifyDelete,
	notifyDirect,
	notifyEdit,
	notifyTracked,
	type Notice
} from '$lib/server/notify';
import { larryGroups, syncMembers } from '$lib/server/discord/larry';
import { fakeLarry } from './larry';

const NOTICE: Notice = {
	audience: 'training-admins',
	title: 'Something to look at',
	summary: 'A made-up notice.'
};

const envOf = (larry: ReturnType<typeof fakeLarry>) =>
	({ LARRY: larry.binding }) as unknown as Partial<Env>;

beforeEach(() => {
	vi.spyOn(console, 'error').mockImplementation(() => {});
	vi.spyOn(console, 'warn').mockImplementation(() => {});
	vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
	vi.restoreAllMocks();
});

describe('fakeLarry', () => {
	it('records channel messages, queued or posted, with a message id for a post', async () => {
		const larry = fakeLarry();

		expect(await notify(envOf(larry), NOTICE)).toBe('sent');
		expect(await notifyTracked(envOf(larry), NOTICE)).toEqual({
			outcome: 'sent',
			messageId: 'm1'
		});

		expect(larry.channel.map((message) => message.channel)).toEqual([
			'training-admin-alerts',
			'training-admin-alerts'
		]);
		expect(larry.notices().map((embed) => embed?.title)).toEqual([
			'Something to look at',
			'Something to look at'
		]);
	});

	it('answers a direct message queued, or no-account for a CID with none', async () => {
		const larry = fakeLarry({ noAccount: ['1000002'] });

		expect(await notifyDirect(envOf(larry), '1000001', NOTICE)).toBe('sent');
		expect(await notifyDirect(envOf(larry), '1000002', NOTICE)).toBe('no-account');

		expect(larry.direct.map((message) => message.cid)).toEqual(['1000001']);
		expect(larry.calls.map(({ method, refused }) => [method, refused])).toEqual([
			['enqueueDirect', false],
			['enqueueDirect', false]
		]);
	});

	it('records edits and deletes', async () => {
		const larry = fakeLarry();

		await notifyEdit(envOf(larry), 'm7', NOTICE);
		await notifyDelete(envOf(larry), 'instructors', 'm8');

		expect(larry.edits).toEqual([expect.objectContaining({ messageId: 'm7' })]);
		expect(larry.deletes).toEqual([{ channel: 'instructor-actions', messageId: 'm8' }]);
	});

	it('answers group posts in turn, then posted, keeping only what was posted', async () => {
		const larry = fakeLarry({ groupAnswers: ['no-room', 'not-live'] });
		const groups = larryGroups(envOf(larry))!;
		const post = { source: 'training', key: 's-gc', notice: { title: 'Hello', body: 'Hi.' } };

		const answers = [
			await groups.postToGroup(post),
			await groups.postToGroup(post),
			await groups.postToGroup(post)
		];

		expect(answers).toEqual(['no-room', 'not-live', 'posted']);
		expect(larry.groups).toEqual([post]);
	});

	it('records syncMembers, declining the CIDs it is told to', async () => {
		const larry = fakeLarry({ declined: { 1000002: 'Synced moments ago' } });

		await syncMembers(envOf(larry), ['1000001', '1000002']);

		expect(larry.synced).toEqual([[1000001, 1000002]]);
		expect(console.log).toHaveBeenCalledWith(
			'[training-tools] larry declined to sync',
			JSON.stringify([{ cid: 1000002, queued: false, reason: 'Synced moments ago' }])
		);
	});

	it('refuses a method when told to, for every call or the ones picked', async () => {
		const larry = fakeLarry();
		larry.refuse('enqueue');
		larry.refuse('enqueueDirect', (message) => message.cid === '1000003', 'identity is down');

		expect(await notify(envOf(larry), NOTICE)).toBe('failed');
		expect(await notifyDirect(envOf(larry), '1000003', NOTICE)).toBe('failed');
		expect(await notifyDirect(envOf(larry), '1000001', NOTICE)).toBe('sent');

		expect(larry.channel).toEqual([]);
		expect(larry.direct.map((message) => message.cid)).toEqual(['1000001']);
		expect(larry.calls.map(({ method, refused }) => [method, refused])).toEqual([
			['enqueue', true],
			['enqueueDirect', true],
			['enqueueDirect', false]
		]);
		expect(console.error).toHaveBeenCalledWith(
			'[training-tools] notify: "Something to look at" was refused',
			new Error('identity is down')
		);
	});

	it('queues a refused post instead, as notifyTracked does', async () => {
		const larry = fakeLarry();
		larry.refuse('send');

		expect(await notifyTracked(envOf(larry), NOTICE)).toEqual({ outcome: 'sent', messageId: null });
		expect(larry.calls.map((call) => call.method)).toEqual(['send', 'enqueue']);
	});
});
