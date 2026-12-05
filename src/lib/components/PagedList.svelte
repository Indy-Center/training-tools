<script lang="ts" generics="T">
	import { tick, type Snippet } from 'svelte';
	import { Pagination } from '@indy-center/centerline-svelte';
	import PageCount from '$lib/components/PageCount.svelte';
	import { showListTop } from '$lib/show-list-top';

	/**
	 * A flush panel's list split into pages, with Centerline's `Pagination`
	 * under it. Every page is drawn into one grid cell and all but the current
	 * one hidden (`visibility: hidden` and `inert`, so out of the accessibility
	 * tree and focus), so the list is its tallest page's height from the first
	 * click, at any width, and moving page never moves what's below.
	 *
	 * A page change also brings the list's top into view when it is off screen
	 * and moves focus to the list (`showListTop`), so every panel using this
	 * component gets that with no code of its own.
	 *
	 * Workaround: Centerline's `Pagination` will size the list to its tallest
	 * page itself. Once training-tools is on the release that does, use that and
	 * drop this component.
	 */
	let {
		items,
		perPage,
		page = $bindable(1),
		label,
		children
	}: {
		items: T[];
		perPage: number;
		page?: number;
		/** The pager's name for screen readers ("Timeline pages"). */
		label: string;
		/** One page's rows, as `<li>`s: drawn once for each page. */
		children: Snippet<[rows: T[], page: number]>;
	} = $props();

	let list: HTMLElement | undefined = $state();

	const pages = $derived(
		Array.from({ length: Math.ceil(items.length / perPage) }, (_, index) =>
			items.slice(index * perPage, (index + 1) * perPage)
		)
	);
</script>

<div class="grid outline-none" tabindex="-1" bind:this={list}>
	{#each pages as rows, index (index)}
		{@const current = index + 1 === page}
		<ul
			class="col-start-1 row-start-1 divide-y divide-border"
			class:invisible={!current}
			inert={!current}
			aria-hidden={current ? undefined : 'true'}
		>
			{@render children(rows, index + 1)}
		</ul>
	{/each}
</div>
{#if pages.length > 1}
	<div class="flex flex-wrap items-center justify-center gap-x-4 border-t border-border px-4 py-3">
		<Pagination
			bind:page
			onchange={async () => {
				await tick();
				showListTop(list);
			}}
			pageCount={pages.length}
			{label}
		/>
		<PageCount {page} pageCount={pages.length} />
	</div>
{/if}
