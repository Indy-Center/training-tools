<script lang="ts">
	import { enhance } from '$app/forms';
	import { Button, Icon, Time, confirmAction } from '@indy-center/centerline-svelte';
	import { mdiCheckCircle } from '@mdi/js';
	import type { WaitlistRow } from '$lib/waitlist';
	import { posting } from './posting';
	import { rowActions } from './row-actions';

	/**
	 * Where a student is with the VATUSA written course: not needed, to be
	 * assigned, assigned and awaited, or passed. The button is the step the
	 * row's offers allow.
	 */
	let {
		row,
		busy = $bindable(false)
	}: {
		row: WaitlistRow;
		/** Shared with every other form on the sheet. */
		busy?: boolean;
	} = $props();

	const step = $derived(rowActions(row).vatusa);

	function ask() {
		return confirmAction(
			step === 'assignVatusa'
				? {
						title: `Assign the VATUSA ${row.exam} course to ${row.name}?`,
						message: '',
						confirmLabel: `Assign ${row.exam}`
					}
				: {
						title: `Manually mark the VATUSA ${row.exam} course as passed for ${row.name}?`,
						message: '',
						confirmLabel: 'Mark passed'
					}
		);
	}
</script>

{#if !row.exam}
	<span class="text-muted-foreground">Not needed</span>
{:else if row.vatusaCompletedOn}
	<span class="inline-flex items-center gap-1 whitespace-nowrap">
		<Icon path={mdiCheckCircle} class="text-success" />
		Passed <Time value={row.vatusaCompletedOn} show="date" />
	</span>
{:else}
	{#if row.vatusaAssignedOn}
		<p class="mb-2 whitespace-nowrap">
			{row.exam} assigned <Time value={row.vatusaAssignedOn} show="date" />
		</p>
	{/if}
	{#if step}
		<form method="POST" action="?/{step}" use:enhance={posting((on) => (busy = on), { ask })}>
			<input type="hidden" name="id" value={row.id} />
			<Button
				type="submit"
				size="sm"
				variant={step === 'assignVatusa' ? 'primary' : 'secondary'}
				class="whitespace-nowrap"
				disabled={busy}
				>{step === 'assignVatusa' ? `Assign ${row.exam}` : 'Mark passed'}<span class="sr-only"
					>, {row.name}</span
				></Button
			>
		</form>
	{/if}
{/if}
