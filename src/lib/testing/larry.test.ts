import { describe, expect, it } from 'vitest';
import { notify, notifyDirect, notifyTracked, type Notice } from '$lib/server/notify';
import { larryGroups } from '$lib/server/discord/larry';
import { fakeLarry } from './larry';

const NOTICE: Notice = {
	audience: 'training-admins',
	title: 'Something to look at',
	summary: 'A made-up notice.'
};

const envOf = (larry: ReturnType<typeof fakeLarry>) =>
	({ LARRY: larry.binding }) as unknown as Partial<Env>;

describe('fakeLarry', () => {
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
