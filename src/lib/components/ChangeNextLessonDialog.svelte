<script lang="ts">
	import { enhance } from '$app/forms';
	import type { SubmitFunction } from '@sveltejs/kit';
	import { Button, Field, Modal, Select } from '@indy-center/centerline-svelte';
	import type { WaitlistRow } from '$lib/waitlist';

	/**
	 * Change next lesson, staff's: the lesson plan a student's next lesson is
	 * on. Shared by the request page's actions and `/waitlist`'s row menu, each
	 * posting to its own page's `?/changeNextLesson`.
	 */
	let {
		open = $bindable(false),
		row,
		busy = false,
		submitted
	}: {
		open: boolean;
		row: WaitlistRow;
		busy?: boolean;
		/** The page's own way of posting a form. */
		submitted: SubmitFunction;
	} = $props();

	const uid = $props.id();
	let plan = $state('');

	/** Begins on the plan of the lesson they are on, else the first. */
	$effect(() => {
		if (!open) return;
		plan =
			(row.choices.find((choice) => choice.code === row.lesson?.code) ?? row.choices[0])?.id ?? '';
	});
</script>

<Modal bind:open title="Change next lesson: {row.name}">
	<form id="next-{uid}" method="POST" action="?/changeNextLesson" use:enhance={submitted}>
		<input type="hidden" name="id" value={row.id} />
		<Field
			label="Next lesson"
			hint="{row.teacher
				? `${row.name} and ${row.teacher} see this.`
				: `${row.name} sees this.`} A lesson plan that wasn’t passed stays outstanding."
		>
			{#snippet children(control)}
				<Select {...control} name="plan" bind:value={plan}>
					{#each row.choices as choice (choice.id)}
						<option value={choice.id}>{choice.code} {choice.title}</option>
					{/each}
				</Select>
			{/snippet}
		</Field>
	</form>
	{#snippet actions()}
		<Button variant="secondary" onclick={() => (open = false)}>Cancel</Button>
		<Button type="submit" form="next-{uid}" {busy} busyLabel="Saving" disabled={!plan}>Save</Button>
	{/snippet}
</Modal>
