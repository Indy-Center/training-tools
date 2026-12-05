<script lang="ts">
	import { enhance } from '$app/forms';
	import type { SubmitFunction } from '@sveltejs/kit';
	import { Alert, Button, Field, Modal, Select } from '@indy-center/centerline-svelte';
	import { COURSES } from '$lib/courses';
	import { courseChangeWarnings } from '$lib/course-change';
	import type { WaitlistRow } from '$lib/waitlist';

	/**
	 * Change course: the course to move a request to, and what the move loses.
	 * Shared by the request page's actions and `/waitlist`'s row menu, each
	 * posting to its own page's `?/changeCourse`.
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
	let newCourse = $state('');
	const losses = $derived(newCourse === '' ? [] : courseChangeWarnings(row, newCourse));

	$effect(() => {
		if (open) newCourse = '';
	});
</script>

<Modal bind:open title="Change course: {row.name}" size="sm">
	<form
		id="course-{uid}"
		method="POST"
		action="?/changeCourse"
		use:enhance={submitted}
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
		<Button variant="secondary" onclick={() => (open = false)}>Cancel</Button>
		<Button type="submit" form="course-{uid}" {busy} busyLabel="Saving" disabled={!newCourse}>
			Change course
		</Button>
	{/snippet}
</Modal>
