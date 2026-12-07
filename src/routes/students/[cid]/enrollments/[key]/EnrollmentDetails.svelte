<script lang="ts">
	import { enhance } from '$app/forms';
	import { invalidateAll } from '$app/navigation';
	import { tick } from 'svelte';
	import { Alert, Button, Field, Input, Select, toast } from '@indy-center/centerline-svelte';
	import {
		CARD_DATE_FIELDS,
		type Card,
		type RemovalReasonChoice,
		type StageChoice
	} from '$lib/card-page';
	import { holdWarning } from '$lib/course-completion';
	import { courseChangeWarnings, courseField } from '$lib/course-change';
	import { COURSES } from '$lib/courses';
	import type { WaitlistRow } from '$lib/waitlist';

	/**
	 * The request's TRK card as one form, saved to the card: its stage, RE
	 * Instructor, removal reason (on a move to Removed) and dates. Posts
	 * `?/edit`; the page re-creates it each time the card is read back.
	 */
	type Props = {
		issueKey: string;
		course: string;
		card: Pick<Card, 'status' | 'reInstructor' | 'dates'>;
		/** The student's roster rating id, or null: a holder of the course's rating owes no exam. */
		held: number | null;
		/** The card's stage and each move Jira offers it, Completed left out. */
		stages: StageChoice[];
		/** RE Instructor's options (Jira's select options). */
		examiners: { id: string; value: string }[];
		/** Asked for on a move to Removed: the reasons an admin may choose. */
		removalReasons: RemovalReasonChoice[];
		/** The last save's refusal, from the action. */
		error?: string;
		/** The request as `/waitlist` has it, for Course; null where staff get no actions. */
		row: WaitlistRow | null;
	};

	let { issueKey, course, card, held, stages, examiners, removalReasons, error, row }: Props =
		$props();

	// Course: changed through Change course's action and rules, not the card form's save.
	const courseState = $derived(courseField(row?.offers ?? null));
	const currentCourse = () => course;
	let newCourse = $state(currentCourse());
	const courseLosses = $derived(
		row && newCourse !== course ? courseChangeWarnings(row, newCourse) : []
	);

	// The form starts from the card; the page re-creates it when the card is read again.
	const initial = () => ({
		stage: card.status ?? '',
		examiner: card.reInstructor ?? '',
		// No default: a move to Removed waits for one to be picked.
		removalReason: '',
		dates: Object.fromEntries(
			CARD_DATE_FIELDS.map(({ key }) => [key, card.dates[key] ?? ''])
		) as Record<(typeof CARD_DATE_FIELDS)[number]['key'], string>
	});
	let values = $state(initial());
	let busy = $state(false);
	let errorBox = $state<HTMLElement>();

	// An examiner Jira no longer lists stays choosable, so a save leaves it alone.
	const examinerChoices = $derived(
		card.reInstructor &&
			!examiners.some((option) => option.value.toLowerCase() === card.reInstructor!.toLowerCase())
			? [{ id: '', value: card.reInstructor }, ...examiners]
			: examiners
	);

	const chosen = $derived(stages.find((choice) => choice.name === values.stage));
	const removing = $derived(chosen?.removal ?? false);
	// Only one stage to pick (at Audit, only the audit completes it): nothing to change.
	const locked = $derived(stages.length < 2);
	const atAudit = $derived(locked && (stages[0]?.audit ?? false));

	const warning = $derived(
		chosen?.audit
			? holdWarning(
					course,
					{
						trainingCompleted: values.dates.trainingCompleted || null,
						reFailed: values.dates.reFailed || null,
						reCompleted: values.dates.reCompleted || null,
						reInstructor: values.examiner || null
					},
					held
				)
			: null
	);
</script>

<form
	method="POST"
	action="?/edit"
	class="flex flex-col gap-6"
	use:enhance={({ action }) => {
		busy = true;
		const changingCourse = action.search === '?/changeCourse';
		return async ({ result, update }) => {
			if (result.type === 'success') {
				toast(
					'success',
					changingCourse && typeof result.data?.sheetDone === 'string'
						? result.data.sheetDone
						: `Saved ${issueKey}.`
				);
			}
			await update({ reset: false });
			// A move Jira refused may still have saved the fields: show the card as it is now.
			if (result.type === 'failure' && result.status === 409) await invalidateAll();
			busy = false;
			if (result.type === 'failure') {
				await tick();
				errorBox?.focus();
			}
		};
	}}
>
	{#if error}
		<div bind:this={errorBox} tabindex="-1" class="outline-none">
			<Alert level="danger">{error}</Alert>
		</div>
	{/if}
	<div class="grid gap-x-4 gap-y-6 sm:grid-cols-2 lg:grid-cols-3">
		<Field
			label="Stage"
			hint={atAudit ? 'This request is at Audit, so it can only be completed.' : undefined}
		>
			{#snippet children(control)}
				<Select {...control} name="stage" bind:value={values.stage} disabled={locked}>
					{#each stages as choice (choice.name)}
						<option value={choice.name}>{choice.name}</option>
					{/each}
				</Select>
			{/snippet}
		</Field>
		<Field label="Course" hint={courseState.hint}>
			{#snippet children(control)}
				<Select {...control} name="course" bind:value={newCourse} disabled={courseState.disabled}>
					{#each COURSES as choice (choice.code)}
						<option value={choice.code}>{choice.name}</option>
					{/each}
				</Select>
			{/snippet}
		</Field>
		{#if removing}
			<Field label="Removal reason" required>
				{#snippet children(control)}
					<Select {...control} name="removalReason" bind:value={values.removalReason}>
						<option value="" disabled>Choose a reason</option>
						{#each removalReasons as choice (choice.name)}
							<option value={choice.name}>{choice.label}</option>
						{/each}
					</Select>
				{/snippet}
			</Field>
		{/if}
		<Field label="RE Instructor">
			{#snippet children(control)}
				<Select {...control} name="examiner" bind:value={values.examiner} class="font-mono">
					<option value="">None</option>
					{#each examinerChoices as option (option.value)}
						<option value={option.value}>{option.value}</option>
					{/each}
				</Select>
			{/snippet}
		</Field>
		{#each CARD_DATE_FIELDS as { key, label } (key)}
			<Field {label}>
				{#snippet children(control)}
					<Input {...control} type="date" name={key} bind:value={values.dates[key]} />
				{/snippet}
			</Field>
		{/each}
	</div>

	{#if warning}
		<Alert level="caution">{warning}</Alert>
	{/if}

	{#if row && newCourse !== course && !courseState.disabled}
		<input type="hidden" name="id" value={row.id} />
		{#each courseLosses as loss (loss)}
			<Alert level="caution">{loss}</Alert>
		{/each}
		<div class="flex justify-end">
			<Button
				type="submit"
				variant="secondary"
				formaction="?/changeCourse"
				{busy}
				busyLabel="Saving">Change course</Button
			>
		</div>
	{/if}

	<div class="flex justify-end border-t border-border pt-6">
		<Button type="submit" {busy} busyLabel="Saving">Save</Button>
	</div>
</form>
