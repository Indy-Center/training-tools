<!--
@component
A lesson's tasks in areas that fold. Only areas fold, and each stays as it was left while the
list is on the page, remembered by its number. A task heading (`kind: 'heading'`) is a plain row,
its number and name. A task shows its number and name, then its Know, Do and Read lines and its
teacher note, then the page's own controls (`children`, given the task; leave it out for read-only
rows). Pass each line as it comes: a line with no text isn't shown.

It does not check who is reading: pass `teacherNotes` only for readers allowed to see them.

Going to a task: `scrollToTask(id)` (bind the list), a `#id` link on the same page, or the
address's hash changing to it opens the task's area and scrolls to it. A bare `scrollIntoView`
on the row can't. A list inside a `ContentTabs` panel that isn't chosen: choose its tab first;
that is the page's to do, not this component's.

`level` is the area headings' place in the page's outline; a task's name is one level under.
`class` is for layout only, such as a margin.
-->
<script lang="ts">
	import { mdiChevronRight } from '@mdi/js';
	import { Badge, Heading, Icon, Link } from '@indy-center/centerline-svelte';
	import type { Snippet } from 'svelte';
	import type { HTMLAttributes } from 'svelte/elements';
	import { SvelteSet } from 'svelte/reactivity';
	import TeacherNote from './TeacherNote.svelte';
	import {
		TASK_ROWS_CLASSES as C,
		areaCount,
		areaHolding,
		citationText,
		hasText,
		idFromHash,
		isLinkable,
		isOpen,
		isSamePageLink,
		setOpen,
		shownCitations,
		type TaskArea,
		type TaskRow
	} from './task-rows';

	type Props = Omit<HTMLAttributes<HTMLDivElement>, 'children'> & {
		/** The areas, first to last. */
		areas: TaskArea[];
		/** The area headings' place in the page's outline: `h2` to `h5`. */
		level: 2 | 3 | 4 | 5;
		/** The page's own controls beneath a task, given the task. Without it the rows are read-only. */
		children?: Snippet<[TaskRow]>;
	};

	let { areas, level, children, class: className, ...rest }: Props = $props();

	// The folded areas, by number: kept here rather than in each <details>, so an area the page
	// leaves out for a while comes back as it was.
	const folded = new SvelteSet<string>();

	/** Opens the area holding the row with this id, at once, so whatever comes next can scroll to it. Whether it was folded. */
	function reveal(id: string): boolean {
		if (areaHolding(areas, id) === undefined) return false;
		const details = document.getElementById(id)?.closest('details');
		if (!details || details.open) return false;
		details.open = true;
		return true;
	}

	/** Scrolls to a task, by its id, opening its area first if it is folded. */
	export function scrollToTask(id: string) {
		reveal(id);
		document.getElementById(id)?.scrollIntoView();
	}

	// Not every browser opens a <details> to show the target inside it, and a router that scrolls
	// by itself never asks the browser to. So a link's area is opened before anything follows the
	// link (capture), and for an address that changed without a click, after the browser tried.
	function onclickcapture(event: MouseEvent) {
		const link = event.target instanceof Element && event.target.closest('a');
		if (link instanceof HTMLAnchorElement && isSamePageLink(link, location))
			reveal(idFromHash(link.hash));
	}

	function onhashchange() {
		const id = idFromHash(location.hash);
		if (reveal(id)) document.getElementById(id)?.scrollIntoView();
	}
</script>

<svelte:window {onclickcapture} {onhashchange} />

<div {...rest} class={[C.box, className]}>
	{#each areas as area (area.number)}
		<!-- The group is named, so a closed group in the page's own controls isn't styled as open
		     by the area round it. -->
		<details
			bind:open={() => isOpen(folded, area.number), (open) => setOpen(folded, area.number, open)}
			class={C.area}
		>
			<summary class={C.summary}>
				<span class={C.chevron}>
					<Icon
						path={mdiChevronRight}
						size={20}
						class="group-open/area:rotate-90 motion-safe:transition-transform"
					/>
				</span>
				<span class={C.number}>{area.number}</span>
				{#if area.name}
					<Heading {level} look={4} class="min-w-0 flex-1 basis-40">{area.name}</Heading>
				{/if}
				<span class={C.count}>{areaCount(area)}</span>
			</summary>
			<!-- Preflight takes the list style off, and Safari then stops calling it a list, so the
			     role is said again. -->
			<!-- svelte-ignore a11y_no_redundant_roles -->
			<ol role="list" class={C.rows}>
				{#each area.rows as row (row.id)}
					{#if row.kind === 'heading'}
						<li id={row.id} class={[C.columns, C.heading]}>
							<span class={C.number}>{row.number}</span>
							<span>{row.name}</span>
						</li>
					{:else}
						{@render task(row)}
					{/if}
				{/each}
			</ol>
		</details>
	{/each}
</div>

{#snippet task(row: TaskRow)}
	{@const citations = shownCitations(row.citations)}
	<li id={row.id} class={[C.columns, 'py-4']}>
		<span class={[C.number, 'leading-6']}>{row.number}</span>
		<Heading
			level={(level + 1) as 3 | 4 | 5 | 6}
			look={4}
			class="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1"
		>
			{row.name}
			{#if row.optional}
				<Badge size="sm" variant="gray">Optional</Badge>
			{/if}
		</Heading>
		{#if hasText(row.knowledge)}
			<span class={C.label}>Know</span>
			<p class="min-w-0">{row.knowledge}</p>
		{/if}
		{#if hasText(row.skill)}
			<span class={C.label}>Do</span>
			<p class="min-w-0">{row.skill}</p>
		{/if}
		{#if citations.length > 0}
			<span class={C.label}>Read</span>
			<!-- svelte-ignore a11y_no_redundant_roles -->
			<ul role="list" class={C.citations}>
				{#each citations as citation, index (index)}
					<li class={C.citation}>
						{#if isLinkable(citation.url)}
							<Link href={citation.url} target="_blank" rel="noopener noreferrer" class={C.link}
								><span
									>{citationText(citation)}<span class="sr-only"> (opens in a new tab)</span></span
								></Link
							>
						{:else}
							{citationText(citation)}
						{/if}
					</li>
				{/each}
			</ul>
		{/if}
		<TeacherNote note={row.teacherNotes} class={C.wide} />
		{#if children}
			<div class={[C.wide, 'empty:hidden']}>{@render children(row)}</div>
		{/if}
	</li>
{/snippet}
