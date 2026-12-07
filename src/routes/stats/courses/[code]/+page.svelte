<script lang="ts">
	import { enhance } from '$app/forms';
	import { goto, invalidateAll } from '$app/navigation';
	import { tick } from 'svelte';
	import {
		Alert,
		Breadcrumbs,
		EmptyState,
		Field,
		PageHeader,
		Panel,
		Select,
		Switch,
		Text
	} from '@indy-center/centerline-svelte';
	import { CMS_UNREADABLE, NO_PUBLISHED_EDITION } from '$lib/gradesheets-switch';
	import Report from '$lib/components/reports/Report.svelte';
	import { REPORT_UNREADABLE } from '$lib/course-report';

	let { data, form } = $props();

	/** What the switch shows: the saved state, until it is flipped and while that saves. */
	let on = $derived(data.on);
	let saving = $state(false);
	let switchForm = $state<HTMLFormElement>();
	let refusal = $state<HTMLDivElement>();

	/** With no published edition the switch isn't offered, unless it is on and so can go off. */
	const offered = $derived(data.edition !== 'no-edition' || data.on);
</script>

<svelte:head>
	<title>{data.course.code} | Training | Indy Center</title>
</svelte:head>

<Breadcrumbs
	items={[
		{ href: '/stats/courses', label: 'Courses' },
		{ href: `/stats/courses/${data.course.code}`, label: data.course.code }
	]}
	class="mb-4"
/>
<PageHeader title={data.course.label} class="mb-6" />

<div class="flex flex-col gap-6">
	<Panel title="Gradesheets" level={2}>
		<div class="flex flex-col gap-4">
			{#if form?.switchError}
				<!-- Focused by the page, not reached by Tab, so it draws no focus ring. -->
				<div bind:this={refusal} tabindex="-1" class="outline-none">
					<Alert level="danger">{form.switchError}</Alert>
				</div>
			{:else if data.edition === 'cms-unreadable'}
				<Alert level="caution">{CMS_UNREADABLE}</Alert>
			{/if}

			{#if data.edition === 'no-edition'}
				<Text class="text-muted-foreground">{NO_PUBLISHED_EDITION}</Text>
			{/if}

			{#if offered}
				<form
					method="POST"
					action="?/switch"
					bind:this={switchForm}
					use:enhance={() => {
						saving = true;
						return async ({ result, update }) => {
							await update({ reset: false });
							// A refusal leaves the switch as it was saved, which may be someone else's save.
							if (result.type !== 'success') {
								await invalidateAll();
								on = data.on;
							}
							saving = false;
							await tick();
							if (result.type === 'failure') refusal?.focus();
						};
					}}
				>
					<Switch
						label="Teachers grade {data.course.code} lessons with gradesheets"
						name="on"
						bind:checked={on}
						disabled={saving}
						onchange={() => switchForm?.requestSubmit()}
					/>
				</form>
			{/if}
		</div>
	</Panel>

	{#if data.editions.length}
		<Field label="Edition" class="max-w-64">
			{#snippet children(control)}
				<Select
					{...control}
					value={data.chosen ?? ''}
					onchange={(event) =>
						goto(`?edition=${encodeURIComponent(event.currentTarget.value)}`, {
							keepFocus: true,
							noScroll: true
						})}
				>
					{#each data.editions as edition (edition.id)}
						<option value={edition.id}>{edition.label}</option>
					{/each}
				</Select>
			{/snippet}
		</Field>
	{/if}

	{#if data.report}
		<Report report={data.report} />
	{:else if data.unreadable}
		<Alert level="caution">{REPORT_UNREADABLE}</Alert>
	{:else}
		<EmptyState size="inline">No gradesheets yet.</EmptyState>
	{/if}
</div>
