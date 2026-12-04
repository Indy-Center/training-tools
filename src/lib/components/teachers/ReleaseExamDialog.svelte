<script lang="ts">
	import { enhance } from '$app/forms';
	import { invalidateAll } from '$app/navigation';
	import type { SubmitFunction } from '@sveltejs/kit';
	import { ConfirmDialog, Field, Textarea } from '@indy-center/centerline-svelte';
	import { RELEASE_REASON_MAX_LENGTH, releaseReasonError, releaseTitle } from '$lib/exam-release';

	/**
	 * Release this exam's dialog (decisions/0055), for the examiner on `/teach`
	 * and on a request's page, and for a training admin there: a required
	 * Reason, then `?/releaseExam` on the page it sits on, with the request's
	 * `id`. The confirm button always closes a `ConfirmDialog`, so a reason
	 * that won't do (here, or by the action's `releaseError`) opens it again
	 * with the message on the field.
	 */
	let {
		open = $bindable(false),
		enrollmentId,
		student,
		busy = $bindable(false)
	}: {
		open?: boolean;
		enrollmentId: string;
		/** The student's name, for the question. */
		student: string;
		/** True while the action runs. */
		busy?: boolean;
	} = $props();

	let reason = $state('');
	let error = $state<string | undefined>(undefined);
	let form = $state<HTMLFormElement>();

	// Each time it opens from the menu it starts empty; reopened for an error, it keeps both.
	let reopening = false;
	$effect(() => {
		if (!open) return;
		if (reopening) {
			reopening = false;
			return;
		}
		reason = '';
		error = undefined;
	});

	function showError(message: string) {
		error = message;
		reopening = true;
		open = true;
	}

	function confirm() {
		const wrong = releaseReasonError(reason);
		if (wrong) return showError(wrong);
		form?.requestSubmit();
	}

	const submitted: SubmitFunction = () => {
		busy = true;
		return async ({ result, update }) => {
			busy = false;
			if (result.type === 'failure' && typeof result.data?.releaseError === 'string') {
				showError(result.data.releaseError);
				return;
			}
			await update();
			// A refused release can still have changed what is on the card.
			if (result.type !== 'success') await invalidateAll();
		};
	};
</script>

<ConfirmDialog
	bind:open
	title={releaseTitle(student)}
	confirmLabel="Release"
	danger
	onconfirm={confirm}
>
	<!-- novalidate: an empty Reason shows its own words rather than the browser's bubble. -->
	<form method="POST" action="?/releaseExam" novalidate bind:this={form} use:enhance={submitted}>
		<input type="hidden" name="id" value={enrollmentId} />
		<Field label="Reason" required hint="{reason.length} / {RELEASE_REASON_MAX_LENGTH}" {error}>
			{#snippet children(control)}
				<Textarea
					{...control}
					name="reason"
					rows={3}
					maxlength={RELEASE_REASON_MAX_LENGTH}
					bind:value={reason}
				/>
			{/snippet}
		</Field>
	</form>
</ConfirmDialog>
