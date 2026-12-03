<script lang="ts">
	import { enhance } from '$app/forms';
	import { invalidateAll } from '$app/navigation';
	import { tick } from 'svelte';
	import {
		Alert,
		Breadcrumbs,
		PageHeader,
		Panel,
		Switch,
		Text
	} from '@indy-center/centerline-svelte';
	import { CMS_UNREADABLE, NO_PUBLISHED_EDITION } from '$lib/gradesheets-switch';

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
</div>
