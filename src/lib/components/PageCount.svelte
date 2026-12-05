<script lang="ts">
	import { pageLabel } from '$lib/page-label';

	/**
	 * "Page x of y" beside a Centerline `Pagination`, which it sits in a row
	 * with. Hidden from the accessibility tree: the pager already names the
	 * current page (`aria-current="page"` on a button labelled "Page 2"), so
	 * reading this too would say it twice.
	 */
	let { page, pageCount }: { page: number; pageCount: number } = $props();

	const label = $derived(pageLabel(page, pageCount));
</script>

{#if label}
	<span aria-hidden="true" class="text-sm text-muted-foreground">{label}</span>
{/if}
