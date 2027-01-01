<script lang="ts">
	import { Icon } from '@indy-center/centerline-svelte';
	import { mdiOpenInNew } from '@mdi/js';

	let { class: className }: { class?: string } = $props();
</script>

<!-- Put last inside a link or button that opens a new tab: the mark, and the words for a screen reader. -->
<Icon path={mdiOpenInNew} class={className} /><span class="sr-only"> (opens in a new tab)</span>
