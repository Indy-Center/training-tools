<script lang="ts">
	import { enhance } from '$app/forms';
	import type { SubmitFunction } from '@sveltejs/kit';
	import { Button, Field, Modal, Select, Textarea } from '@indy-center/centerline-svelte';
	import { SAY_WHY } from '$lib/placing';

	/**
	 * Place at a lesson plan: the plan to start at and why. Shared by the
	 * request page's actions and `/waitlist`'s row menu, each posting to its own
	 * page's `?/place`. A reason is asked for before anything is posted.
	 */
	let {
		open = $bindable(false),
		name,
		id,
		place,
		placedCode = null,
		busy = false,
		submitted
	}: {
		open: boolean;
		/** The student, for the title. */
		name: string;
		/** The request's id. */
		id: string;
		/** The plans to place at and the revision the form carries. */
		place: { choices: { id: string; code: string; title: string }[]; revision: number };
		/** The plan the latest placing was at, which Start at begins on. */
		placedCode?: string | null;
		busy?: boolean;
		/** The page's own way of posting a form. */
		submitted: SubmitFunction;
	} = $props();

	const uid = $props.id();
	let startAt = $state('');
	let why = $state('');
	let tried = $state(false);

	/** Start at begins on the plan of the latest placing, else the second plan, as drawn. */
	$effect(() => {
		if (!open) return;
		const choices = place.choices;
		startAt =
			choices.find((choice) => choice.code === placedCode)?.id ??
			(choices[1] ?? choices[0])?.id ??
			'';
		why = '';
		tried = false;
	});

	const placeSubmitted: SubmitFunction = (input) => {
		if (!why.trim()) {
			tried = true;
			input.cancel();
			return;
		}
		// A reason that passed: the form resets after a good post, which empties `why`,
		// and "Say why." must not show for that until the dialog closes.
		tried = false;
		return submitted(input);
	};
</script>

<Modal bind:open title="Place at a lesson plan: {name}">
	<!-- novalidate: an empty Why shows "Say why." rather than the browser's own bubble. -->
	<form
		id="place-{uid}"
		method="POST"
		action="?/place"
		novalidate
		use:enhance={placeSubmitted}
		class="flex flex-col gap-4"
	>
		<input type="hidden" name="id" value={id} />
		<input type="hidden" name="revision" value={place.revision} />
		<Field label="Start at">
			{#snippet children(control)}
				<Select {...control} name="plan" bind:value={startAt}>
					{#each place.choices as choice (choice.id)}
						<option value={choice.id}>{choice.code} {choice.title}</option>
					{/each}
				</Select>
			{/snippet}
		</Field>
		<Field
			label="Why"
			required
			hint="Staff see this; the student sees only that they were placed."
			error={tried && !why.trim() ? SAY_WHY : undefined}
		>
			{#snippet children(control)}
				<Textarea {...control} name="why" rows={3} bind:value={why} />
			{/snippet}
		</Field>
	</form>
	{#snippet actions()}
		<Button variant="secondary" onclick={() => (open = false)}>Cancel</Button>
		<Button type="submit" form="place-{uid}" {busy} busyLabel="Placing">Place</Button>
	{/snippet}
</Modal>
