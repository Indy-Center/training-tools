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
	import { auditConfirmation, auditWarning, mayComplete, nowHolds } from '$lib/audit';
	import { enrollmentPagePath } from '$lib/card-page';
	import { findCourse } from '$lib/courses';

	let { data, form } = $props();

	type Request = (typeof data.requests)[number];

	/** The request being closed, so only its button shows as busy and the rest wait. */
	let busyId = $state<string | null>(null);
	let refusal = $state<HTMLDivElement>();
</script>

<svelte:head>
	<title>Indy Center | Training audit</title>
</svelte:head>

<PageHeader title="Training audit" class="mb-6" />

{#if form?.auditError}
	<div bind:this={refusal} tabindex="-1" class="mb-6 outline-none">
		<Alert level="danger">{form.auditError}</Alert>
	</div>
{/if}

{#snippet student(request: Request)}
	<Member name={request.name} cid={request.cid} href="/students/{request.cid}" />
{/snippet}

{#snippet card(request: Request)}
	{#if request.issueKey}
		<Link href={enrollmentPagePath(request.cid, request.issueKey)} class="font-mono">
			{request.issueKey}
		</Link>
	{/if}
{/snippet}

{#snippet holds(request: Request)}
	{#if !request.certification}
		<span class="text-muted-foreground">no certification</span>
	{/if}
	{#each nowHolds(request.certification, request.endorsements) as credential (credential.code)}
		<Credential code={credential.code} name={credential.name} kind={credential.kind} />
	{/each}
{/snippet}

{#snippet warning(request: Request)}
	{@const words = auditWarning(request)}
	{#if words}
		<Text size="small" class="flex gap-2 text-foreground-soft">
			<Icon path={mdiAlertOutline} class="mt-0.5 shrink-0 text-warning" />
			<span>{words}</span>
		</Text>
	{/if}
{/snippet}

{#snippet complete(request: Request)}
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

{#if data.requests.length === 0}
	<Panel title="Waiting for audit" level={2} icon={panelIcon}>
		<EmptyState size="inline">Nothing is waiting for an audit.</EmptyState>
	</Panel>
{:else}
	<!-- Below 1024, a list. -->
	<Panel title="Waiting for audit" level={2} icon={panelIcon} flush class="lg:hidden">
		<ul class="divide-y divide-border">
			{#each data.requests as request (request.id)}
				<li class="flex flex-col items-start gap-3 px-4 py-3 sm:flex-row sm:justify-between">
					<div class="min-w-0 flex-1">
						<div class="flex flex-wrap items-center gap-2">
							{@render student(request)}
							{@render card(request)}
							<Badge size="sm">{request.course}</Badge>
						</div>
						<Text size="small" class="mt-1 text-muted-foreground">
							{findCourse(request.course)?.name ?? request.course} · taught by
							<span class="font-mono">{request.teacher ?? '—'}</span>
							{#if request.examiner}
								· examined by <span class="font-mono">{request.examiner}</span>
							{/if}
						</Text>
						<div class="mt-2 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
							<span>Now holds</span>
							{@render holds(request)}
						</div>
						{#if request.appliedAt}
							<Text size="small" class="mt-1 text-muted-foreground">
								Applied <Time value={request.appliedAt} show="datetime" />
							</Text>
						{/if}
						{#if auditWarning(request)}
							<div class="mt-2">{@render warning(request)}</div>
						{/if}
					</div>
					{@render complete(request)}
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
				{#each data.requests as request (request.id)}
					<tr>
						<Th scope="row">{@render student(request)}</Th>
						<td>{@render card(request)}</td>
						<td><Badge size="sm">{request.course}</Badge></td>
						<td class="font-mono">{request.teacher ?? '—'}</td>
						<td class="font-mono">{request.examiner ?? '—'}</td>
						<td>
							<span class="inline-flex flex-wrap items-center gap-1.5">
								{@render holds(request)}
							</span>
						</td>
						<td class="whitespace-nowrap">
							{#if request.appliedAt}
								<Time value={request.appliedAt} show="datetime" />
							{:else}
								<span class="text-muted-foreground">Not yet</span>
							{/if}
						</td>
						<td class="text-right">{@render complete(request)}</td>
					</tr>
					{#if auditWarning(request)}
						<tr data-continues>
							<td colspan="8">{@render warning(request)}</td>
						</tr>
					{/if}
				{/each}
			</tbody>
		</Table>
	</Panel>
{/if}
