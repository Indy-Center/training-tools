<script lang="ts">
	import type { Snippet } from 'svelte';

	type Props = {
		/** What to do next: two thirds from `md`, first on a phone. */
		children: Snippet;
		/** Context beside it, one third. Left out, the page is one column. */
		side?: Snippet;
	};

	let { children, side }: Props = $props();
</script>

<!-- A student page's body under its PageHeader. One column is max-w-3xl, at the header's left edge, never centred. -->
{#if side}
	<div class="grid items-start gap-6 md:grid-cols-3">
		<div class="flex min-w-0 flex-col gap-6 md:col-span-2">{@render children()}</div>
		<div class="flex min-w-0 flex-col gap-6">{@render side()}</div>
	</div>
{:else}
	<div class="flex max-w-3xl min-w-0 flex-col gap-6">{@render children()}</div>
{/if}
