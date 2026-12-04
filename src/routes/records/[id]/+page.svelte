<script lang="ts">
	import {
		Alert,
		Badge,
		Breadcrumbs,
		DescriptionList,
		PageHeader,
		Panel,
		Prose,
		Time,
		formatDuration
	} from '@indy-center/centerline-svelte';
	import { page } from '$app/state';
	import { recordTrail } from '$lib/trails';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	// The record's name when it was read; "Training record" when VATUSA can't be.
	const crumbs = $derived(
		recordTrail(
			page.params.id ?? '',
			data.state === 'unreadable' ? 'Training record' : data.record.name
		)
	);
</script>

<svelte:head>
	<title>Training record | Training | Indy Center</title>
</svelte:head>

<div class="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 py-8">
	{#if data.state === 'unreadable'}
		<Breadcrumbs items={crumbs} />
		<PageHeader title="Training record" />
		<Alert level="caution">VATUSA’s records can’t be read right now.</Alert>
	{:else}
		{@const record = data.record}
		<Breadcrumbs items={crumbs} />
		<PageHeader title={record.name}>
			<Time value={record.day} show="date" />
			{#if record.result}<Badge size="sm" variant={record.result.variant}
					>{record.result.label}</Badge
				>{/if}
		</PageHeader>
		<Panel title="Details" level={2}>
			<DescriptionList>
				<div>
					<dt>Teacher</dt>
					<dd>{record.teacher ?? '–'}</dd>
				</div>
				<div>
					<dt>Position</dt>
					<dd class="font-mono">{record.position}</dd>
				</div>
				<div>
					<dt>Length</dt>
					<dd>{record.minutes === null ? '–' : formatDuration(record.minutes, 'short')}</dd>
				</div>
			</DescriptionList>
		</Panel>
		<Panel title="Notes" level={2}>
			{#if record.notes}
				<!-- VATUSA's HTML, cleaned to the tags it keeps (`cleanCtrsNotes`): links get rel="noopener", images are dropped. -->
				<Prose as="div" class="max-w-none">{@html record.notes}</Prose>
			{:else}
				<p class="text-muted-foreground">No notes.</p>
			{/if}
		</Panel>
	{/if}
</div>
