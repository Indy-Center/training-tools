<script lang="ts">
	import type { Snippet } from 'svelte';
	import { Button, Icon, Panel, Prose } from '@indy-center/centerline-svelte';
	import type { CopyBlock } from '$lib/content/training';
	import NewTabMark from './NewTabMark.svelte';

	type Props = {
		/** A block from `$lib/content/training`: title, body and buttons. */
		copy: CopyBlock;
		/** The title's icon, an `@mdi/js` path. */
		path: string;
		/** The heading's level: 2 under the page's `h1`. */
		level?: 2 | 3 | 4 | 5 | 6;
		/** Data the page draws between the body and the buttons. */
		children?: Snippet;
		class?: string;
	};

	let { copy, path, level = 2, children, class: className }: Props = $props();
</script>

<Panel title={copy.title} {level} class={className}>
	{#snippet icon()}<Icon {path} />{/snippet}
	<div class="flex flex-col gap-4">
		{#if copy.body}
			<!-- {@html} is safe: the HTML is compiled at build time from markdown in this repo (vite.config.ts). -->
			<Prose as="div" class="max-w-none">{@html copy.body}</Prose>
		{/if}

		{@render children?.()}

		{#if copy.actions?.length}
			<div class="flex flex-wrap gap-3">
				{#each copy.actions as action (action.href + action.label)}
					<Button
						href={action.href}
						variant={action.style ?? 'primary'}
						target={action.external ? '_blank' : undefined}
						rel={action.external ? 'noopener noreferrer' : undefined}
					>
						{action.label}
						{#if action.external}<NewTabMark class="ml-1" />{/if}
					</Button>
				{/each}
			</div>
		{/if}
	</div>
</Panel>
