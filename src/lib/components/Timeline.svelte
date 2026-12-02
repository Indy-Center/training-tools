<script lang="ts">
	import { untrack } from 'svelte';
	import {
		Badge,
		Credential,
		EmptyState,
		Icon,
		Pagination,
		Panel,
		Text,
		Time
	} from '@indy-center/centerline-svelte';
	import {
		mdiAccountGroup,
		mdiCertificate,
		mdiSchool,
		mdiSeal,
		mdiTimelineClockOutline
	} from '@mdi/js';
	import { findCredential } from '$lib/certifications';
	import type { TimelineEntry } from '$lib/server/timeline';

	/**
	 * A person's timeline, one log per person: whatever page they are on, the
	 * entries are `getTimeline(cid)`'s, newest first, five to a page.
	 */
	let {
		entries,
		names = {},
		class: cls = ''
	}: {
		entries: TimelineEntry[];
		/** CID to display name, for whoever made each change. */
		names?: Record<string, string>;
		class?: string;
	} = $props();

	const PER_PAGE = 5;
	let page = $state(1);
	const pageCount = $derived(Math.ceil(entries.length / PER_PAGE));
	const shown = $derived(entries.slice((page - 1) * PER_PAGE, page * PER_PAGE));

	const KINDS = {
		roster: mdiAccountGroup,
		teacher: mdiSchool,
		qualification: mdiSeal,
		certification: mdiCertificate
	} as const;

	// Keeps the tallest page's height, so a shorter page doesn't move what's
	// below; a new width rewraps the rows, so it starts again from the page shown.
	let height = $state(0);
	let width = $state(0);
	let tallest = $state(0);
	$effect(() => {
		if (height > tallest) tallest = height;
	});
	$effect(() => {
		void width;
		tallest = untrack(() => height);
	});
</script>

<Panel title="Timeline" level={2} flush class={cls}>
	{#snippet icon()}<Icon path={mdiTimelineClockOutline} />{/snippet}
	{#if entries.length === 0}
		<EmptyState size="inline" class="px-4 py-6">
			Nothing has been recorded for this controller yet.
		</EmptyState>
	{:else}
		<div style:min-height={tallest ? `${tallest}px` : undefined}>
			<ul class="divide-y divide-border" bind:clientHeight={height} bind:clientWidth={width}>
				{#each shown as entry, index (`${page}-${index}`)}
					{@const credential = entry.tag ? findCredential(entry.tag) : undefined}
					<li class="flex gap-3 px-4 py-3">
						<Icon path={KINDS[entry.kind]} class="mt-0.5 shrink-0 text-muted-foreground" />
						<div class="min-w-0">
							<div class="flex flex-wrap items-center gap-2">
								{#if entry.tag}
									<Credential
										code={entry.tag}
										name={credential?.name ?? null}
										kind={credential?.kind ?? null}
									/>
								{/if}
								<span>{entry.title}</span>
								{#if entry.flag}<Badge size="sm" pill variant="orange">{entry.flag}</Badge>{/if}
							</div>
							{#if entry.detail}
								<Text size="small" class="mt-1 whitespace-pre-line text-muted-foreground">
									{entry.detail}
								</Text>
							{/if}
							<Text size="small" class="mt-1 text-muted-foreground">
								<Time value={entry.at} show="datetime" />{#if entry.actor}{' '}·
									{#if names[entry.actor]}{names[entry.actor]}{:else}<span class="font-mono"
											>{entry.actor}</span
										>{/if}{/if}
							</Text>
						</div>
					</li>
				{/each}
			</ul>
		</div>
		<Pagination
			bind:page
			{pageCount}
			label="Timeline pages"
			class="justify-center border-t border-border px-4 py-3"
		/>
	{/if}
</Panel>
