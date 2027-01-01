<script lang="ts">
	import { enhance } from '$app/forms';
	import { Button, Select, confirmAction } from '@indy-center/centerline-svelte';
	import type { RemovalReasonChoice } from '$lib/card-page';
	import { slotsLabel, type WaitlistRow } from '$lib/waitlist';
	import { posting } from './posting';
	import RowMenu from './RowMenu.svelte';
	import { rowActions } from './row-actions';

	/**
	 * A student's teacher, and what staff can do with the request, as the row's
	 * offers allow (`rowActions()`). The main button is the usual next step:
	 * give them the teacher picked in the row, or change the one they have. The
	 * rest are behind the arrow beside it. Where no teacher can be given yet,
	 * the row says why and the arrow stands alone as "Actions".
	 */
	let {
		row,
		removalReasons,
		busy = $bindable(false)
	}: {
		row: WaitlistRow;
		/** What Remove asks for. */
		removalReasons: RemovalReasonChoice[];
		/** Shared with every other form on the sheet. */
		busy?: boolean;
	} = $props();

	const uid = $props.id();
	const actions = $derived(rowActions(row));
	const step = $derived(actions.teacher);
	const choosing = $derived(step?.kind === 'assign' || step?.kind === 'change');

	/** Their teacher now, when the board's value is one of ours; else nobody picked. */
	const known = $derived(row.teachers.some((teacher) => teacher.cid === row.teacherCid));
	let picked = $derived(known ? (row.teacherCid ?? '') : '');

	function ask() {
		if (step?.kind !== 'change') return Promise.resolve(true);
		const to = row.teachers.find((teacher) => teacher.cid === picked)?.label ?? 'nobody';
		return confirmAction({
			title: `Change ${row.name}’s teacher?`,
			message: `From ${row.teacher ?? 'nobody'} to ${to}.`,
			confirmLabel: 'Change teacher'
		});
	}
</script>

<div class="flex flex-wrap items-center gap-2">
	{#if step?.kind === 'waiting'}
		<!-- The reason takes the dropdown's width, so the actions line up with every other row's.
		     Past the VATUSA course, it is that nobody may teach the course: a warning. -->
		<span class="w-48 max-w-full {row.gate.open ? 'text-warning' : 'text-muted-foreground'}"
			>{step.words}</span
		>
	{:else if choosing}
		<form
			id="teacher-{uid}"
			method="POST"
			action="?/{step?.kind === 'assign' ? 'assignTeacher' : 'changeTeacher'}"
			class="w-48 max-w-full"
			use:enhance={posting((on) => (busy = on), { ask })}
		>
			<input type="hidden" name="id" value={row.id} />
			<Select aria-label="Teacher for {row.name}" name="teacher" required bind:value={picked}>
				{#if !known}
					<option value="">{row.teacher ?? 'Choose a teacher'}</option>
				{/if}
				{#each row.teachers as teacher (teacher.cid)}
					<option value={teacher.cid}
						>{teacher.label}{teacher.cid === picked ? '' : ` ${slotsLabel(teacher.slots)}`}</option
					>
				{/each}
			</Select>
		</form>
	{/if}
	<div class="flex">
		{#if choosing}
			<Button
				type="submit"
				form="teacher-{uid}"
				variant={step?.kind === 'assign' ? 'primary' : 'secondary'}
				class="whitespace-nowrap {actions.menu.length ? 'rounded-r-none' : ''}"
				disabled={busy || !picked}
				>{step?.kind === 'assign' ? 'Assign' : 'Change'}<span class="sr-only">, {row.name}</span
				></Button
			>
		{/if}
		<RowMenu
			{row}
			menu={actions.menu}
			{removalReasons}
			attached={choosing}
			variant={step?.kind === 'assign' ? 'primary' : 'secondary'}
			bind:busy
		/>
	</div>
</div>
{#if row.examiner}
	<p class="mt-1 text-sm text-muted-foreground">Examiner: {row.examiner}</p>
{/if}
