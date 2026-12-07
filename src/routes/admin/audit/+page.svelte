<script lang="ts">
	import { enhance } from '$app/forms';
	import { invalidateAll } from '$app/navigation';
	import { tick } from 'svelte';
	import {
		Alert,
		Badge,
		Button,
		Credential,
		EmptyState,
		Icon,
		Link,
		Member,
		PageHeader,
		Panel,
		Table,
		Text,
		Th,
		Time,
		confirmAction
	} from '@indy-center/centerline-svelte';
	import { mdiAlertOutline, mdiClipboardCheckOutline } from '@mdi/js';
	import { auditConfirmation, auditRowView, mayComplete } from '$lib/audit';

	let { data, form } = $props();

	/** Each request with what the table and the list show for it. */
	const rows = $derived(data.requests.map((request) => ({ request, view: auditRowView(request) })));
	type Row = (typeof rows)[number];

	/** The request being closed, so only its button shows as busy and the rest wait. */
	let busyId = $state<string | null>(null);
	let refusal = $state<HTMLDivElement>();
</script>

<svelte:head>
	<title>Audit | Training | Indy Center</title>
</svelte:head>

<PageHeader title="Training audit" class="mb-6" />

{#if form?.auditError}
	<!-- Focused by the page, not reached by Tab, so it draws no focus ring. -->
	<div bind:this={refusal} tabindex="-1" class="mb-6 outline-none">
		<Alert level="danger">{form.auditError}</Alert>
	</div>
{/if}

{#snippet student({ request }: Row)}
	<Member name={request.name} cid={request.cid} href="/students/{request.cid}" />
{/snippet}

{#snippet card({ view }: Row)}
	{#if view.cardHref}
		<Link href={view.cardHref} class="font-mono">{view.cardKey}</Link>
	{/if}
{/snippet}

{#snippet holds({ view }: Row)}
	{#if view.noCertification}
		<span class="text-muted-foreground">no certification</span>
	{/if}
	{#each view.holds as credential (credential.code)}
		<Credential code={credential.code} name={credential.name} kind={credential.kind} />
	{/each}
{/snippet}

{#snippet warning(words: string)}
	<Text size="small" class="flex gap-2 text-foreground-soft">
		<Icon path={mdiAlertOutline} class="mt-0.5 shrink-0 text-warning" />
		<span>{words}</span>
	</Text>
{/snippet}

{#snippet complete({ request }: Row)}
	<form
		method="POST"
		action="?/complete"
		class="shrink-0"
		use:enhance={async ({ cancel }) => {
			if (!(await confirmAction(auditConfirmation(request.name)))) return cancel();

			busyId = request.id;
			return async ({ result, update }) => {
				await update();
				// A refusal can mean the row changed under the page (moved on the board).
				if (result.type === 'failure') await invalidateAll();
				busyId = null;
				await tick();
				if (result.type === 'failure') refusal?.focus();
			};
		}}
	>
		<input type="hidden" name="id" value={request.id} />
		<Button
			type="submit"
			size="sm"
			busy={busyId === request.id}
			busyLabel="Completing"
			disabled={!mayComplete(request, busyId)}
		>
			Audit complete
		</Button>
	</form>
{/snippet}

{#snippet panelIcon()}<Icon path={mdiClipboardCheckOutline} />{/snippet}

{#if rows.length === 0}
	<Panel title="Waiting for audit" level={2} icon={panelIcon}>
		<EmptyState size="inline">Nothing is waiting for an audit.</EmptyState>
	</Panel>
{:else}
	<!-- Below 1024, a list. -->
	<Panel title="Waiting for audit" level={2} icon={panelIcon} flush class="lg:hidden">
		<ul class="divide-y divide-border">
			{#each rows as row (row.request.id)}
				{@const { request, view } = row}
				<li class="flex flex-col items-start gap-3 px-4 py-3 sm:flex-row sm:justify-between">
					<div class="min-w-0 flex-1">
						<div class="flex flex-wrap items-center gap-2">
							{@render student(row)}
							{@render card(row)}
							<Badge size="sm">{request.course}</Badge>
						</div>
						<Text size="small" class="mt-1 text-muted-foreground">
							{view.courseName} · taught by
							<span class="font-mono">{view.taughtBy}</span>
							{#if view.examinedBy}
								· examined by <span class="font-mono">{view.examinedBy}</span>
							{/if}
						</Text>
						<div class="mt-2 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
							<span>Now holds</span>
							{@render holds(row)}
						</div>
						{#if view.appliedAt}
							<Text size="small" class="mt-1 text-muted-foreground">
								Applied <Time value={view.appliedAt} show="datetime" />
							</Text>
						{/if}
						{#if view.warning}
							<div class="mt-2">{@render warning(view.warning)}</div>
						{/if}
					</div>
					{@render complete(row)}
				</li>
			{/each}
		</ul>
	</Panel>

	<!-- From 1024, a table. -->
	<Panel title="Waiting for audit" level={2} icon={panelIcon} class="hidden lg:block">
		<Table hideCaption>
			{#snippet caption()}Waiting for audit{/snippet}
			<thead>
				<tr>
					<Th scope="col">Student</Th>
					<Th scope="col">Card</Th>
					<Th scope="col">Course</Th>
					<Th scope="col">Taught by</Th>
					<Th scope="col">Examined by</Th>
					<Th scope="col">Now holds</Th>
					<Th scope="col">Applied</Th>
					<td></td>
				</tr>
			</thead>
			<tbody>
				{#each rows as row (row.request.id)}
					{@const { request, view } = row}
					<tr>
						<Th scope="row">{@render student(row)}</Th>
						<td>{@render card(row)}</td>
						<td><Badge size="sm">{request.course}</Badge></td>
						<td class="font-mono">{view.taughtBy}</td>
						<td class="font-mono">{view.examinedBy ?? '—'}</td>
						<td>
							<span class="inline-flex flex-wrap items-center gap-1.5">
								{@render holds(row)}
							</span>
						</td>
						<td class="whitespace-nowrap">
							{#if view.appliedAt}
								<Time value={view.appliedAt} show="datetime" />
							{:else}
								<span class="text-muted-foreground">Not yet</span>
							{/if}
						</td>
						<td class="text-right">{@render complete(row)}</td>
					</tr>
					{#if view.warning}
						<tr data-continues>
							<td colspan="8">{@render warning(view.warning)}</td>
						</tr>
					{/if}
				{/each}
			</tbody>
		</Table>
	</Panel>
{/if}
