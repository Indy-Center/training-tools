<script lang="ts">
	/**
	 * Two values on one scale: a hollow first, a filled second, and a tick to
	 * compare them with. Hovering or focusing it shows all three.
	 */
	let {
		a,
		b,
		min,
		max,
		tick,
		labels,
		format
	}: {
		a: number | null;
		b: number | null;
		min: number;
		max: number;
		tick: number;
		/** What a, b and the tick are, in that order. */
		labels: [string, string, string];
		format: (value: number | null) => string;
	} = $props();

	const at = (v: number) => `${((v - min) / (max - min)) * 100}%`;
	let tip = $state<{ x: number; y: number } | null>(null);

	function show(event: Event) {
		const box = (event.currentTarget as HTMLElement).getBoundingClientRect();
		tip = {
			x: Math.min(Math.max(box.left + box.width / 2, 90), innerWidth - 90),
			y: box.top
		};
	}
</script>

{#if a !== null && b !== null}
	<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
	<div
		class="relative h-6 w-36 cursor-default focus-visible:outline-2 focus-visible:outline-ring"
		tabindex="0"
		role="img"
		aria-label="{labels[0]} {format(a)}, {labels[1]} {format(b)}, {labels[2]} {format(tick)}"
		onpointerenter={show}
		onpointerleave={() => (tip = null)}
		onfocus={show}
		onblur={() => (tip = null)}
	>
		<div class="absolute inset-x-1.5 inset-y-0">
			<span class="absolute top-1/2 right-0 left-0 h-px bg-border"></span>
			<span class="absolute top-1 bottom-1 w-px bg-muted-foreground" style:left={at(tick)}></span>
			<span
				class="absolute top-1/2 h-0.5 -translate-y-1/2 bg-muted-foreground"
				style:left={at(Math.min(a, b))}
				style:width="calc({at(Math.max(a, b))} - {at(Math.min(a, b))})"
			></span>
			<span
				class="absolute top-1/2 size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-muted-foreground bg-card"
				style:left={at(a)}
			></span>
			<span
				class="absolute top-1/2 size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-link ring-2 ring-card"
				style:left={at(b)}
			></span>
		</div>
	</div>
	{#if tip}
		<div
			class="pointer-events-none fixed z-50 -translate-x-1/2 -translate-y-full rounded-md border border-border bg-card px-3 py-2 text-sm shadow-lg"
			style:left="{tip.x}px"
			style:top="{tip.y - 4}px"
		>
			{#each [[b, labels[1]], [a, labels[0]], [tick, labels[2]]] as const as [value, label] (label)}
				<div class="flex gap-2 whitespace-nowrap">
					<b class="text-foreground">{format(value)}</b><span class="text-muted-foreground"
						>{label}</span
					>
				</div>
			{/each}
		</div>
	{/if}
{/if}
