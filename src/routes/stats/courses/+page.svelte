<script lang="ts">
	import { Alert, Badge, Link, PageHeader, Table, Text, Th } from '@indy-center/centerline-svelte';

	let { data } = $props();
</script>

<svelte:head>
	<title>Courses | Training | Indy Center</title>
</svelte:head>

<PageHeader title="Courses" class="mb-6" />
<div class="max-w-4xl">
	{#if data.cmsUnreadable}
		<Alert level="caution" class="mb-4">
			The CMS can't be read right now, so editions aren't shown.
		</Alert>
	{/if}
	<Table hideCaption>
		{#snippet caption()}Courses{/snippet}
		<thead>
			<tr>
				<Th scope="col">Course</Th>
				<Th scope="col">Gradesheets</Th>
				<Th scope="col">Edition</Th>
				<Th scope="col">In training</Th>
				<Th scope="col">Waiting</Th>
			</tr>
		</thead>
		<tbody>
			{#each data.courses as c (c.code)}
				<tr>
					<Th scope="row">
						<span class="flex flex-col">
							<Link href="/stats/courses/{c.code}">{c.name}</Link>
							<span class="font-mono text-sm font-normal text-muted-foreground">{c.code}</span>
						</span>
					</Th>
					<td>
						{#if c.noEdition}
							<Text size="small" class="text-muted-foreground">No published edition</Text>
						{:else}
							<Badge size="sm" pill variant={c.on ? 'green' : 'gray'}>{c.on ? 'On' : 'Off'}</Badge>
						{/if}
					</td>
					<td>{c.edition === null ? '—' : `Edition ${c.edition}`}</td>
					<td class="tabular-nums">{c.inTraining}</td>
					<td class="tabular-nums">{c.waiting}</td>
				</tr>
			{/each}
		</tbody>
	</Table>
</div>
