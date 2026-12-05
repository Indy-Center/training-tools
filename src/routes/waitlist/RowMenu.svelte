<script lang="ts">
	import { enhance } from '$app/forms';
	import { DropdownMenu, DropdownMenuItem, confirmAction } from '@indy-center/centerline-svelte';
	import AvailabilityDialog from '$lib/components/AvailabilityDialog.svelte';
	import ChangeCourseDialog from '$lib/components/ChangeCourseDialog.svelte';
	import ChangeNextLessonDialog from '$lib/components/ChangeNextLessonDialog.svelte';
	import PlaceDialog from '$lib/components/PlaceDialog.svelte';
	import RemoveDialog from '$lib/components/RemoveDialog.svelte';
	import type { RemovalReasonChoice } from '$lib/card-page';
	import type { WaitlistRow } from '$lib/waitlist';
	import { posting } from './posting';
	import type { MenuAction } from './row-actions';

	/**
	 * The rest of what can be done with a student, behind an arrow: keeping
	 * them in line, Change next lesson, Place at a lesson plan, Edit availability,
	 * Withdraw and Remove,
	 * each only where the row's offers allow it (`rowActions()`). Nothing is
	 * drawn when none is.
	 */
	let {
		row,
		menu,
		removalReasons,
		attached = false,
		variant = 'secondary',
		busy = $bindable(false)
	}: {
		row: WaitlistRow;
		/** The rows to list, from `rowActions()`. */
		menu: MenuAction[];
		/** What Remove asks for: the reasons an admin may choose. */
		removalReasons: RemovalReasonChoice[];
		/** The arrow half of a split button; otherwise a button that says "Actions". */
		attached?: boolean;
		variant?: 'primary' | 'secondary';
		/** Shared with every other form on the sheet. */
		busy?: boolean;
	} = $props();

	const forms: Record<string, HTMLFormElement> = $state({});

	let editingAvailability = $state(false);
	let placing = $state(false);
	let removing = $state(false);
	let changing = $state(false);
	let changingCourse = $state(false);

	const setBusy = (on: boolean) => (busy = on);
	const closing = posting(setBusy, {
		after: () => {
			placing = false;
			removing = false;
			changing = false;
			changingCourse = false;
		}
	});

	/** Post one of the simple actions, asking first where the sheet always has. */
	async function post(
		action: string,
		question?: { title: string; message?: string; confirmLabel: string }
	) {
		if (question && !(await confirmAction({ message: '', ...question }))) return;
		forms[action]?.requestSubmit();
	}
</script>

{#each menu.filter( (action) => ['keepInLine', 'stopKeepingInLine', 'withdrawStudent'].includes(action) ) as action (action)}
	<form
		method="POST"
		action="?/{action}"
		class="hidden"
		bind:this={forms[action]}
		use:enhance={posting(setBusy)}
	>
		<input type="hidden" name="id" value={row.id} />
	</form>
{/each}

{#if menu.length > 0}
	<DropdownMenu
		label="More actions for {row.name}"
		text={attached ? undefined : 'Actions'}
		{attached}
		{variant}
		disabled={busy}
	>
		{#each menu as action (action)}
			{#if action === 'stopKeepingInLine'}
				<DropdownMenuItem
					onclick={() =>
						post('stopKeepingInLine', {
							title: `Stop keeping ${row.name} in line?`,
							message:
								'If they have been off the home roster for 24 hours, the next pass removes their request, and closes it for good if it has been 30 days.',
							confirmLabel: 'Stop keeping in line'
						})}>Stop keeping in line</DropdownMenuItem
				>
			{:else if action === 'keepInLine'}
				<DropdownMenuItem onclick={() => post('keepInLine')}>Keep in line</DropdownMenuItem>
			{:else if action === 'changeCourse'}
				<DropdownMenuItem onclick={() => (changingCourse = true)}>Change course</DropdownMenuItem>
			{:else if action === 'changeNextLesson'}
				<DropdownMenuItem onclick={() => (changing = true)}>Change next lesson</DropdownMenuItem>
			{:else if action === 'place'}
				<DropdownMenuItem onclick={() => (placing = true)}>Place at a lesson plan</DropdownMenuItem>
			{:else if action === 'editAvailability'}
				<DropdownMenuItem onclick={() => (editingAvailability = true)}
					>Edit availability</DropdownMenuItem
				>
			{:else if action === 'withdrawStudent'}
				<DropdownMenuItem
					onclick={() =>
						post('withdrawStudent', {
							title: `Withdraw ${row.name} from ${row.courseName}?`,
							confirmLabel: 'Withdraw'
						})}>Withdraw</DropdownMenuItem
				>
			{:else if action === 'removeStudent'}
				<DropdownMenuItem onclick={() => (removing = true)}>Remove</DropdownMenuItem>
			{/if}
		{/each}
	</DropdownMenu>
{/if}

{#if menu.includes('place') && row.place}
	<PlaceDialog
		bind:open={placing}
		name={row.name}
		id={row.id}
		place={row.place}
		placedCode={row.place.placedCode}
		{busy}
		submitted={closing}
	/>
{/if}

{#if menu.includes('editAvailability')}
	<AvailabilityDialog
		bind:open={editingAvailability}
		title="Availability: {row.name}"
		label="When can they train?"
		value={row.availability}
		action="?/editAvailability"
		fields={{ id: row.id }}
	/>
{/if}

{#if menu.includes('changeCourse')}
	<ChangeCourseDialog bind:open={changingCourse} {row} {busy} submitted={closing} />
{/if}

{#if menu.includes('changeNextLesson')}
	<ChangeNextLessonDialog bind:open={changing} {row} {busy} submitted={closing} />
{/if}

{#if menu.includes('removeStudent')}
	<RemoveDialog bind:open={removing} {row} {removalReasons} {busy} submitted={closing} />
{/if}
