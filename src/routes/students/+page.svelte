<script lang="ts">
	import { tick, untrack } from 'svelte';
	import { goto } from '$app/navigation';
	import { showListTop } from '$lib/show-list-top';
	import {
		Badge,
		Credential,
		EmptyState,
		FilterChip,
		Member,
		PageHeader,
		Pagination,
		Panel,
		Rating,
		SearchInput,
		Table,
		Text,
		Th
	} from '@indy-center/centerline-svelte';
	import { findCredential } from '$lib/certifications';
	import PageCount from '$lib/components/PageCount.svelte';
	import type { Student } from '$lib/server/students';
	import { REQUEST_STATUS } from './status';

	let { data } = $props();

	/** How long typing must stop for before the list follows the box. */
	const SEARCH_DELAY_MS = 300;

	// The box is the page's own: what the member types is never overwritten by a
	// load it has already moved past. It follows the address only when that
	// changes from elsewhere (a link, Back into the page).
	let query = $state(untrack(() => data.query));
	let sent = untrack(() => data.query);
	$effect(() => {
		const loaded = data.query;
		untrack(() => {
			if (loaded !== sent) query = sent = loaded;
		});
	});

	let timer: ReturnType<typeof setTimeout> | undefined;
	$effect(() => () => clearTimeout(timer));

	/** `/students` for a search, the chip and a page; page 1 is left out. */
	function href(q: string, open: boolean, page = 1) {
		const params = new URLSearchParams();
		if (q) params.set('q', q);
		if (open) params.set('open', '1');
		if (page > 1) params.set('page', String(page));
		return `/students${params.size ? `?${params}` : ''}`;
	}

	// Searching as you type: back to page 1, focus kept in the box, and the
	// address replaced rather than pushed, so Back leaves the page instead of
	// stepping through each letter. Without JavaScript the form submits as a GET.
	function search() {
		clearTimeout(timer);
		timer = setTimeout(() => {
			sent = query;
			goto(href(query, data.open), { replaceState: true, keepFocus: true, noScroll: true });
		}, SEARCH_DELAY_MS);
	}

	// Enter submits the form, which SvelteKit sends as a GET; drop the pending one.
	function submitted() {
		clearTimeout(timer);
		sent = query;
	}

	function toggleOpen() {
		clearTimeout(timer);
		sent = query;
		goto(href(query, !data.open), { keepFocus: true });
	}

	let list: HTMLElement | undefined = $state();

	async function toPage(page: number) {
		await goto(href(data.query, data.open, page), { keepFocus: true, noScroll: true });
		await tick();
		showListTop(list);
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
			<Badge size="sm" pill variant={REQUEST_STATUS[student.open.status]?.[1] ?? 'gray'}>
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

<PageHeader title="Students" class="mb-6">
	Every controller on the roster, enrolled or not, and anyone with a request.
</PageHeader>

<!-- A GET so a search is a shareable URL and the back button works. -->
<form
	method="GET"
	role="search"
	onsubmit={submitted}
	class="mb-4 flex flex-col gap-3 sm:flex-row sm:items-end"
>
	<SearchInput
		label="Search controllers and requests"
		placeholder="Name or CID"
		name="q"
		bind:value={query}
		oninput={search}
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
			No controller or request matches that. This searches the ZID roster and anyone with a request,
			so someone who has left the roster without one won&rsquo;t appear.
		</EmptyState>
	{:else}
		<div class="outline-none" tabindex="-1" bind:this={list}>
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
		</div>
		{#if data.pageCount > 1}
			<div
				class="flex flex-wrap items-center justify-center gap-x-4 border-t border-border px-4 py-3"
			>
				<Pagination
					page={data.page}
					pageCount={data.pageCount}
					onchange={toPage}
					label="Student pages"
				/>
				<PageCount page={data.page} pageCount={data.pageCount} />
			</div>
		{/if}
	{/if}
</Panel>
