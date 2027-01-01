<script lang="ts">
	import { enhance } from '$app/forms';
	import type { SubmitFunction } from '@sveltejs/kit';
	import { Button, Field, Modal, Select } from '@indy-center/centerline-svelte';
	import type { RemovalReasonChoice } from '$lib/card-page';

	/**
	 * Remove: ending a request staff are closing, with the reason that goes on
	 * the card. Shared by the request page's actions and `/waitlist`'s row menu,
	 * each posting to its own page's `?/removeStudent`. The button waits for a
	 * reason, so no error is shown for a missing one.
	 */
	let {
		open = $bindable(false),
		row,
		removalReasons,
		busy = false,
		submitted
	}: {
		open: boolean;
		row: { id: string; name: string; courseName: string };
		/** The reasons an admin may choose. */
		removalReasons: RemovalReasonChoice[];
		busy?: boolean;
		/** The page's own way of posting a form. */
		submitted: SubmitFunction;
	} = $props();

	const uid = $props.id();
	let reason = $state('');

	$effect(() => {
		if (open) reason = '';
	});
</script>

<Modal bind:open title="Remove {row.name} from {row.courseName}?" size="sm">
	<form
		id="remove-{uid}"
		method="POST"
		action="?/removeStudent"
		use:enhance={submitted}
		class="flex flex-col gap-6"
	>
		<input type="hidden" name="id" value={row.id} />
		<p>
			Remove is for a request staff are ending: no response, not eligible, a duplicate or mistake,
			or another reason. The reason goes on the card. If the student is giving it up, use Withdraw.
		</p>
		<Field label="Reason" required>
			{#snippet children(control)}
				<Select {...control} name="reason" bind:value={reason}>
					<option value="" disabled>Choose a reason</option>
					{#each removalReasons as choice (choice.name)}
						<option value={choice.name}>{choice.label}</option>
					{/each}
				</Select>
			{/snippet}
		</Field>
	</form>
	{#snippet actions()}
		<Button variant="secondary" onclick={() => (open = false)}>Cancel</Button>
		<Button
			type="submit"
			form="remove-{uid}"
			variant="danger"
			{busy}
			busyLabel="Removing"
			disabled={!reason}
		>
			Remove
		</Button>
	{/snippet}
</Modal>
