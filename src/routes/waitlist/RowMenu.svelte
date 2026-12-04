<script lang="ts">
	import { enhance } from '$app/forms';
	import {
		Alert,
		Button,
		DropdownMenu,
		DropdownMenuItem,
		Field,
		Modal,
		Select,
		confirmAction
	} from '@indy-center/centerline-svelte';
	import AvailabilityDialog from '$lib/components/AvailabilityDialog.svelte';
	import PlaceDialog from '$lib/components/PlaceDialog.svelte';
	import type { RemovalReasonChoice } from '$lib/card-page';
	import { COURSES } from '$lib/courses';
	import { courseChangeWarnings } from '$lib/course-change';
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

	const uid = $props.id();
	const forms: Record<string, HTMLFormElement> = $state({});

	let editingAvailability = $state(false);
	let placing = $state(false);
	let removing = $state(false);
	let reason = $state('');
	let changing = $state(false);
	let plan = $state('');
	let changingCourse = $state(false);
	let newCourse = $state('');
	const losses = $derived(newCourse === '' ? [] : courseChangeWarnings(row, newCourse));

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

	function changeNext() {
		plan =
			(row.choices.find((choice) => choice.code === row.lesson?.code) ?? row.choices[0])?.id ?? '';
		changing = true;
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
				<DropdownMenuItem
					onclick={() => {
						newCourse = '';
						changingCourse = true;
					}}>Change course</DropdownMenuItem
				>
			{:else if action === 'changeNextLesson'}
				<DropdownMenuItem onclick={changeNext}>Change next lesson</DropdownMenuItem>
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
				<DropdownMenuItem
					onclick={() => {
						reason = '';
						removing = true;
					}}>Remove</DropdownMenuItem
				>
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
	<Modal bind:open={changingCourse} title="Change course: {row.name}" size="sm">
		<form
			id="course-{uid}"
			method="POST"
			action="?/changeCourse"
			use:enhance={closing}
			class="flex flex-col gap-6"
		>
			<input type="hidden" name="id" value={row.id} />
			<Field
				label="New course"
				hint="{row.name} keeps their date joined and their place in line."
				required
			>
				{#snippet children(control)}
					<Select {...control} name="course" bind:value={newCourse}>
						<option value="" disabled>Choose a course</option>
						{#each COURSES.filter((course) => course.code !== row.course) as course (course.code)}
							<option value={course.code}>{course.name} ({course.code})</option>
						{/each}
					</Select>
				{/snippet}
			</Field>
			{#each losses as loss (loss)}
				<Alert level="caution">{loss}</Alert>
			{/each}
		</form>
		{#snippet actions()}
			<Button variant="secondary" onclick={() => (changingCourse = false)}>Cancel</Button>
			<Button type="submit" form="course-{uid}" {busy} busyLabel="Saving" disabled={!newCourse}
				>Change course</Button
			>
		{/snippet}
	</Modal>
{/if}

{#if menu.includes('changeNextLesson')}
	<Modal bind:open={changing} title="Change next lesson: {row.name}">
		<form id="next-{uid}" method="POST" action="?/changeNextLesson" use:enhance={closing}>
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
			<Button variant="secondary" onclick={() => (changing = false)}>Cancel</Button>
			<Button type="submit" form="next-{uid}" {busy} busyLabel="Saving" disabled={!plan}
				>Save</Button
			>
		{/snippet}
	</Modal>
{/if}

{#if menu.includes('removeStudent')}
	<Modal bind:open={removing} title="Remove {row.name} from {row.courseName}?" size="sm">
		<form
			id="remove-{uid}"
			method="POST"
			action="?/removeStudent"
			use:enhance={closing}
			class="flex flex-col gap-6"
		>
			<input type="hidden" name="id" value={row.id} />
			<p>
				Remove is for a request staff are ending: no response, not eligible, a duplicate or mistake,
				or another reason. The reason goes on the card. If the student is giving it up, use
				Withdraw.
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
			<Button variant="secondary" onclick={() => (removing = false)}>Cancel</Button>
			<Button
				type="submit"
				form="remove-{uid}"
				variant="danger"
				{busy}
				busyLabel="Removing"
				disabled={!reason}>Remove</Button
			>
		{/snippet}
	</Modal>
{/if}
