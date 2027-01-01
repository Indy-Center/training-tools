<script lang="ts">
	import type { Snippet } from 'svelte';
	import { PageHeader, Rating } from '@indy-center/centerline-svelte';

	/**
	 * A person's page header, the same on each of a person's pages: their name,
	 * then on one line their standing on this page (`status`, a badge), CID,
	 * rating, what they are on this page and their pronouns, with whatever the
	 * page adds after them (`more`), a line under it (`children`) and the page's
	 * buttons (`actions`).
	 */
	let {
		name,
		cid,
		rating,
		about,
		pronouns = null,
		status,
		more,
		children,
		actions,
		class: cls = ''
	}: {
		name: string;
		cid: string;
		/** Left out when nobody recorded one. */
		rating: string | number | null;
		/** What they are on this page: "Home controller", "Mentor". */
		about: string;
		/** As they set them; left out when not set. */
		pronouns?: string | null;
		/** First on the line, as close to the name as `PageHeader` allows. */
		status?: Snippet;
		more?: Snippet;
		children?: Snippet;
		actions?: Snippet;
		class?: string;
	} = $props();
</script>

<PageHeader title={name} class={cls} {actions}>
	<span class="flex flex-wrap items-center gap-x-2 gap-y-1">
		{#if status}{@render status()}{/if}
		<span>CID <span class="font-mono">{cid}</span></span>
		{#if rating !== null}<span aria-hidden="true">·</span><Rating {rating} />{/if}
		<span aria-hidden="true">·</span><span>{about}</span>
		{#if pronouns}<span aria-hidden="true">·</span><span>{pronouns}</span>{/if}
		{#if more}<span aria-hidden="true">·</span>{@render more()}{/if}
	</span>
	{#if children}<span class="mt-2 block">{@render children()}</span>{/if}
</PageHeader>
