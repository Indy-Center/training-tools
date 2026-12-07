<script lang="ts">
	import type { Snippet } from 'svelte';
	import { Link } from '@indy-center/centerline-svelte';
	import { notificationLabel } from '$lib/enrollment-status';

	/**
	 * The facts under a student's name on a teacher's lists (`/teach`'s Your
	 * students and Rating exams), as two columns of the same short lines: when
	 * and how to reach them on the left, and the list's own lines on the right.
	 * One under the other on a phone.
	 *
	 * Contact shows only what the page was given, as a way to reach them with no
	 * label of its own: their address, or a link to their Discord profile (where
	 * Message opens a DM). Where the page holds neither, it names the means.
	 */
	let {
		availability,
		notificationPreference = null,
		contactEmail = null,
		contactDiscordId = null,
		lines
	}: {
		availability: string | null;
		/** How they asked to be reached; null to show no Contact line. */
		notificationPreference?: 'discord' | 'email' | null;
		contactEmail?: string | null;
		contactDiscordId?: string | null;
		/** The right column: `<dt>`s and `<dd>`s. Left out, there is one column. */
		lines?: Snippet;
	} = $props();
</script>

<div
	class="mt-3 grid gap-x-8 gap-y-2 text-sm sm:grid-cols-2 [&_dl]:grid [&_dl]:min-w-0 [&_dl]:grid-cols-[4.5rem_1fr] [&_dl]:content-start [&_dl]:gap-x-3 [&_dl]:gap-y-1 [&_dt]:text-muted-foreground"
>
	<dl>
		<dt>Available</dt>
		<dd class="whitespace-pre-line">{availability ?? 'Not given'}</dd>
		{#if notificationPreference}
			<dt>Contact</dt>
			<dd>
				{#if contactEmail}
					<Link href="mailto:{contactEmail}">{contactEmail}</Link>
				{:else if contactDiscordId}
					<Link
						href="https://discord.com/users/{contactDiscordId}"
						target="_blank"
						rel="noopener noreferrer"
						>{notificationLabel(notificationPreference)}<span class="sr-only">
							(opens in a new tab)</span
						></Link
					>
				{:else}
					<!-- Neither held: the means alone. -->
					{notificationLabel(notificationPreference)}
				{/if}
			</dd>
		{/if}
	</dl>
	{#if lines}
		<dl>{@render lines()}</dl>
	{/if}
</div>
