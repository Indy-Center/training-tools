<script lang="ts">
	import { goto } from '$app/navigation';
	import {
		Badge,
		Credential,
		EmptyState,
		FilterChip,
		Member,
		PageHeader,
		Panel,
		Rating,
		SearchInput,
		Table,
		Text,
		Th,
		type BadgeVariant
	} from '@indy-center/centerline-svelte';
	import { findCredential } from '$lib/certifications';
	import type { Student } from '$lib/server/students';
	import { REQUEST_STATUS } from './status';

	let { data } = $props();

	// The box is the page's own until it is sent; Enter sends it, as a GET.
	let query = $derived(data.query);

	function toggleOpen() {
		const params = new URLSearchParams();
		if (data.query) params.set('q', data.query);
		if (!data.open) params.set('open', '1');
		goto(`/students${params.size ? `?${params}` : ''}`, { keepFocus: true });
	}

	const name = (code: string) => findCredential(code)?.name ?? null;
	const title = $derived(
		data.query.trim()
			? `Results for “${data.query.trim()}”`
			: data.open
				? 'With an open request'
				: 'Everyone'
	);
</script>

<svelte:head>
	<title>Students | Training | Indy Center</title>
</svelte:head>

{#snippet who(student: Student)}
	{#if student.membership === null}Not on the roster{:else}{student.membership === 'home'
			? 'Home'
			: 'Visiting'}{/if}
{/snippet}
{#snippet holds(student: Student)}
	{#if student.certification || student.endorsements.length}
		<span class="flex flex-wrap gap-1">
			{#if student.certification}
				<Credential
					code={student.certification}
					name={name(student.certification)}
					kind="certification"
				/>
			{/if}
			{#each student.endorsements as code (code)}
				<Credential {code} name={name(code)} kind="endorsement" />
			{/each}
		</span>
	{:else}
		<span class="text-muted-foreground">No certification</span>
	{/if}
{/snippet}
{#snippet training(student: Student)}
	{#if student.open}
		<span class="flex flex-wrap items-center gap-2">
			<Badge size="sm">{student.open.course}</Badge>
			<Badge
				size="sm"
				pill
				variant={(REQUEST_STATUS[student.open.status]?.[1] ?? 'gray') as BadgeVariant}
			>
				{REQUEST_STATUS[student.open.status]?.[0] ?? student.open.status}
			</Badge>
		</span>
	{:else}
		<span class="text-muted-foreground">No open request</span>
	{/if}
{/snippet}
{#snippet rating(student: Student)}
	{#if student.rating}<Rating rating={student.rating} />{:else}<span class="text-muted-foreground"
			>&mdash;</span
		>{/if}
{/snippet}

<div class="mx-auto w-full max-w-7xl px-4 pt-8 pb-16">
	<PageHeader title="Students" class="mb-6">
		Every controller on the roster, enrolled or not, and anyone with a request.
	</PageHeader>

	<!-- A GET so a search is a shareable URL and the back button works. -->
	<form method="GET" role="search" class="mb-4 flex flex-col gap-3 sm:flex-row sm:items-end">
		<SearchInput
			label="Search controllers and requests"
			placeholder="Name or CID"
			name="q"
			bind:value={query}
			class="sm:w-80"
		/>
		{#if data.open}<input type="hidden" name="open" value="1" />{/if}
		<FilterChip pressed={data.open} count={data.openCount} onclick={toggleOpen}>
			With an open request
		</FilterChip>
	</form>
	<Text size="small" class="mb-6 text-muted-foreground">
		Matches CID, first name or last name. Operating initials are not searchable yet.
	</Text>

	<Panel {title} level={2} flush>
		{#if data.students.length === 0}
			<EmptyState size="inline" class="px-4 py-6">
				No controller or request matches that. This searches the ZID roster and anyone with a
				request, so someone who has left the roster without one won&rsquo;t appear.
			</EmptyState>
		{:else}
			<div class="hidden lg:block">
				<Table hideCaption>
					{#snippet caption()}Controllers{/snippet}
					<thead>
						<tr>
							<Th scope="col">Controller</Th>
							<Th scope="col">Rating</Th>
							<Th scope="col">Membership</Th>
							<Th scope="col">Holds</Th>
							<Th scope="col">Training</Th>
						</tr>
					</thead>
					<tbody>
						{#each data.students as student (student.cid)}
							<tr>
								<Th scope="row">
									<Member name={student.name} cid={student.cid} href="/students/{student.cid}" />
								</Th>
								<td>{@render rating(student)}</td>
								<td>{@render who(student)}</td>
								<td>{@render holds(student)}</td>
								<td>{@render training(student)}</td>
							</tr>
						{/each}
					</tbody>
				</Table>
			</div>
			<ul class="divide-y divide-border lg:hidden">
				{#each data.students as student (student.cid)}
					<li class="flex flex-col gap-2 px-4 py-3">
						<div class="flex flex-wrap items-center gap-x-3 gap-y-1">
							<Member name={student.name} cid={student.cid} href="/students/{student.cid}" />
							{@render rating(student)}
							<Text size="small" class="text-muted-foreground">{@render who(student)}</Text>
						</div>
						{@render holds(student)}
						{@render training(student)}
					</li>
				{/each}
			</ul>
			{#if data.truncated}
				<Text size="small" class="border-t border-border px-4 py-3 text-muted-foreground">
					Showing the first 50 roster matches. Narrow the search to see more.
				</Text>
			{/if}
		{/if}
	</Panel>
</div>
