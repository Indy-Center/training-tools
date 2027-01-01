<script lang="ts">
	import {
		Alert,
		Badge,
		Breadcrumbs,
		EmptyState,
		Link,
		PageHeader,
		Table,
		Th,
		Time,
		formatDuration
	} from '@indy-center/centerline-svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
</script>

<svelte:head>
	<title>Training records | Training | Indy Center</title>
</svelte:head>

<div class="mx-auto w-full max-w-7xl px-4 py-8">
	<Breadcrumbs
		items={[
			{ href: '/', label: 'Your training' },
			{ href: '/records', label: 'Training records' }
		]}
		class="mb-4"
	/>
	<PageHeader title="Training records" class="mb-6">
		Every training record you have from Indy Center. Other facilities’ are on VATUSA.
	</PageHeader>
	{#if data.vatusa === 'unreadable'}
		<Alert level="caution" class="mb-6">VATUSA’s records can’t be read right now.</Alert>
	{/if}
	{#if data.rows.length}
		<Table hideCaption>
			{#snippet caption()}Training records, newest first{/snippet}
			<thead>
				<tr>
					<Th scope="col">Record</Th>
					<Th scope="col">Date</Th>
					<Th scope="col">Result</Th>
					<Th scope="col">Teacher</Th>
					<Th scope="col">Position</Th>
					<Th scope="col">Length</Th>
				</tr>
			</thead>
			<tbody>
				{#each data.rows as row (row.key)}
					<tr>
						<Th scope="row"><Link href={row.href}>{row.name}</Link></Th>
						<td class="whitespace-nowrap"><Time value={row.day} show="date" /></td>
						<td class="whitespace-nowrap">
							{#if row.result}<Badge size="sm" variant={row.result.variant}
									>{row.result.label}</Badge
								>{:else}–{/if}
						</td>
						<td>{row.teacher ?? '–'}</td>
						<td class="font-mono">{row.position}</td>
						<td class="tabular-nums">
							{row.minutes === null ? '–' : formatDuration(row.minutes, 'short')}
						</td>
					</tr>
				{/each}
			</tbody>
		</Table>
	{:else if data.vatusa === 'readable'}
		<EmptyState size="inline">No training records yet.</EmptyState>
	{/if}
</div>
