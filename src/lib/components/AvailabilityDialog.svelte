<script lang="ts">
	import { enhance } from '$app/forms';
	import { Alert, Button, Field, Modal, Select, Textarea } from '@indy-center/centerline-svelte';
	import { untrack } from 'svelte';
	import { validateAvailability } from '$lib/enrollment';

	/**
	 * The dialog that edits a request's availability, for the student on `/` and for
	 * training admins on `/waitlist` (and a request's page). Give it the saved text
	 * and the named action to post to; it hands the typed text back through
	 * `onsaved` once the action has saved it, and the page's `form` carries the
	 * action's answer as `update()` applies it.
	 *
	 * A refused save keeps the dialog open and what was typed in it, with the
	 * action's message (`availabilityError`) above the box. The form is `novalidate`
	 * so an empty box gets our message, tied to the box by `Field`, not the browser's
	 * tooltip; the box stays `required` for assistive tech.
	 *
	 * Give `contact` (the saved option, or null for none) and a "Contact by"
	 * select, Discord or Email, is posted with it as `notificationPreference`:
	 * the request page's dialog, for training admins and the teacher.
	 */
	let {
		open = $bindable(false),
		title,
		label,
		hint,
		value,
		contact,
		action,
		fields = {},
		onsaved
	}: {
		open?: boolean;
		/** "Your availability", or "Availability: Jo Rivera". */
		title: string;
		/** The box's label: "When can you train?" */
		label: string;
		hint?: string;
		/** What the request holds now; the box starts from it each time the dialog opens. */
		value: string | null;
		/** The saved contact option, `discord` or `email`; leave out for a dialog without the select. */
		contact?: string | null;
		/** The named action, with its `?/`. */
		action: string;
		/** Hidden fields sent with it, such as the request's `id`. */
		fields?: Record<string, string>;
		/** The text as saved, once the action accepted it. */
		onsaved?: (value: string) => void;
	} = $props();

	const formId = $props.id();

	let draft = $state('');
	let contactDraft = $state('');
	let tried = $state(false);
	let refused = $state<string | undefined>();
	let busy = $state(false);

	// Each opening starts from what is saved, with nothing said yet.
	$effect(() => {
		if (open) {
			untrack(() => {
				draft = value ?? '';
				contactDraft = contact ?? '';
				tried = false;
				refused = undefined;
			});
		}
	});

	let invalid = $derived(tried ? validateAvailability(draft) : null);
	let error = $derived(invalid && !invalid.ok ? invalid.error : undefined);
</script>

<Modal bind:open {title}>
	<form
		id={formId}
		method="POST"
		{action}
		novalidate
		class="flex flex-col gap-4"
		use:enhance={({ cancel }) => {
			tried = true;
			refused = undefined;
			if (!validateAvailability(draft).ok) return cancel();
			busy = true;
			return async ({ result, update }) => {
				busy = false;
				if (result.type === 'failure') {
					refused = (result.data?.availabilityError as string | undefined) ?? 'Not saved.';
					return;
				}
				if (result.type === 'success') {
					open = false;
					onsaved?.(draft.trim());
				}
				await update({ reset: false });
			};
		}}
	>
		{#each Object.entries(fields) as [name, fieldValue] (name)}
			<input type="hidden" {name} value={fieldValue} />
		{/each}
		{#if refused}<Alert level="danger">{refused}</Alert>{/if}
		<Field {label} {hint} {error} required>
			{#snippet children(control)}
				<Textarea {...control} name="availability" rows={4} bind:value={draft} />
			{/snippet}
		</Field>
		{#if contact !== undefined}
			<Field label="Contact by">
				{#snippet children(control)}
					<Select {...control} name="notificationPreference" bind:value={contactDraft}>
						{#if !contact}<option value="" disabled>Choose how to contact them</option>{/if}
						<option value="discord">Discord</option>
						<option value="email">Email</option>
					</Select>
				{/snippet}
			</Field>
		{/if}
	</form>
	{#snippet actions()}
		<Button variant="secondary" onclick={() => (open = false)}>Cancel</Button>
		<Button type="submit" form={formId} {busy} busyLabel="Saving">Save</Button>
	{/snippet}
</Modal>
