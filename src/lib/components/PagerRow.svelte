<script lang="ts">
	import { Pagination } from '@indy-center/centerline-svelte';
	import PageCount from '$lib/components/PageCount.svelte';

	/**
	 * Centerline's `Pagination` with "Page x of y" under it, in the border-topped
	 * row that closes a panel. Nothing for one page or none, as the pager itself.
	 *
	 * The pager's `nav` is a size container (`container-type: inline-size`), so
	 * it has no width of its own from its content: it must be stretched by its
	 * parent. This column does that (`items-stretch`, the default); never put
	 * the pager in a row beside the text, where it would shrink to nothing.
	 */
	let {
		page = $bindable(1),
		pageCount,
		label,
		onchange
	}: {
		page?: number;
		pageCount: number;
		/** The pager's name for screen readers. */
		label: string;
		onchange?: (page: number) => void;
	} = $props();
</script>

{#if pageCount > 1}
	<div class="flex flex-col items-stretch gap-1 border-t border-border px-4 py-3">
		<Pagination bind:page {pageCount} {label} {onchange} class="justify-center" />
		<PageCount {page} {pageCount} class="text-center" />
	</div>
{/if}
