<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import { MediaQuery } from 'svelte/reactivity';
	import { deserialize, enhance } from '$app/forms';
	import { page } from '$app/state';
	import {
		Alert,
		Badge,
		Button,
		Checklist,
		ContentTabs,
		EmptyState,
		Heading,
		Link,
		Modal,
		Timer,
		confirmAction
	} from '@indy-center/centerline-svelte';
	import TaskRows from '$lib/components/lessons/TaskRows.svelte';
	import TeacherNote from '$lib/components/lessons/TeacherNote.svelte';
	import { isLinkable } from '$lib/components/lessons/task-rows';
	import {
		STALE_DRAFT,
		parseDraftContent,
		restoredContent,
		sameContent,
		type DraftContent,
		type OutlineEntry
	} from '$lib/lesson-draft';
	import { DraftSaver, type SaveState, type SendResult } from '$lib/lesson-draft-saver';

	let { data } = $props();

	// The browser's copy of what the server hasn't got yet, by draft.
	const copyKey = untrack(() => `lesson-draft:${data.draft.id}`);

	let checked = $state<Record<string, boolean>>(untrack(() => ({ ...data.draft.content.outline })));
	let saveState = $state<SaveState>('saved');
	let restored = $state(false);
	let lastContent: DraftContent = untrack(() => data.draft.content);

	async function send(content: DraftContent, revision: number): Promise<SendResult> {
		const body = new FormData();
		body.set('revision', String(revision));
		body.set('content', JSON.stringify(content));
		const response = await fetch(`${page.url.pathname}?/save`, {
			method: 'POST',
			body,
			headers: { 'x-sveltekit-action': 'true' }
		});
		const result = deserialize(await response.text());
		if (result.type === 'success' && typeof result.data?.revision === 'number') {
			return { revision: result.data.revision };
		}
		// Refused as older than the latest, or the draft is gone (discarded in another tab).
		if (result.type === 'failure' && result.status === 409) return 'stale';
		if (result.type === 'error' && result.status === 404) return 'stale';
		return 'failed';
	}

	const saver = new DraftSaver({
		revision: untrack(() => data.draft.revision),
		send,
		copy: {
			write: (copy) => {
				try {
					localStorage.setItem(copyKey, JSON.stringify(copy));
				} catch {
					// Private mode or full: the server save still goes.
				}
			},
			clear: () => {
				try {
					localStorage.removeItem(copyKey);
				} catch {
					// Nothing to clear.
				}
			}
		},
		onState: (state) => (saveState = state)
	});

	onMount(() => {
		let copy: unknown = null;
		try {
			copy = JSON.parse(localStorage.getItem(copyKey) ?? 'null');
		} catch {
			copy = null;
		}
		const content = restoredContent(copy, {
			revision: data.draft.revision,
			content: data.draft.content
		});
		if (content) {
			checked = { ...content.outline };
			restored = true;
		} else if (copy) {
			localStorage.removeItem(copyKey);
		}
	});

	// Each tick is saved as it changes.
	$effect(() => {
		const content = parseDraftContent({ outline: $state.snapshot(checked) });
		if (!content || sameContent(content, lastContent)) return;
		lastContent = content;
		untrack(() => saver.change(content));
	});

	const statusText: Record<SaveState, string> = {
		saved: 'Saved',
		saving: 'Saving',
		retrying: 'Not saved: trying again',
		stale: 'Not saved'
	};

	// Below md one pane at a time, Tasks first; wider, Tasks is always beside the rest.
	const wide = new MediaQuery('min-width: 48rem', true);
	let selected = $state('tasks');
	let barHeight = $state(0);

	// Each phone tab keeps its scroll place. ContentTabs keeps places too, but
	// here it put them back while the tab left was still the one laid out, so a
	// long tab came back stopped at a short one's end. So the place is read
	// before the switch and put back once the next frame has the new panel.
	let tabsStart = $state<HTMLElement>();
	const places = new Map<string, number>();
	let onScreen: string | undefined;
	$effect.pre(() => {
		const next = selected;
		untrack(() => {
			const from = onScreen;
			onScreen = next;
			if (wide.current || !tabsStart || from === undefined || from === next) return;
			const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
			// Where the page is scrolled when the tab row reaches its stop under the bar.
			const stop = tabsStart.getBoundingClientRect().top + scrollY - (4 * rem + barHeight);
			const past = scrollY - stop;
			places.set(from, past);
			const place = places.get(next) ?? 0;
			// The row still below its stop, and nowhere further down to go back to: stay.
			if (past <= 0 && place <= 0) return;
			requestAnimationFrame(() =>
				scrollTo({ top: stop + Math.max(place, 0), behavior: 'instant' })
			);
		});
	});
	let grades = $state(false);

	const events = $derived(data.scenario?.events ?? []);
	const paneTabs = $derived([
		{ id: 'outline', label: 'Outline', content: outlinePane },
		...(events.length > 0 ? [{ id: 'scenario', label: 'Scenario', content: scenarioPane }] : []),
		{ id: 'resources', label: 'Resources', content: resourcesPane }
	]);
	// On a phone the scenario sits at the top of each tab but Tasks.
	const phoneTabs = $derived([
		{ id: 'tasks', label: 'Tasks', content: tasksPane },
		{ id: 'outline', label: 'Outline', content: phoneOutline },
		...(events.length > 0 ? [{ id: 'scenario', label: 'Scenario', content: phoneScenario }] : []),
		{ id: 'resources', label: 'Resources', content: phoneResources }
	]);

	// So focus and links to a task don't stop under the header, the bar and the tabs.
	$effect(() => {
		const root = document.documentElement;
		root.style.scrollPaddingTop = `calc(4rem + ${barHeight}px + ${wide.current ? 1 : 3.5}rem)`;
		return () => {
			root.style.scrollPaddingTop = '';
		};
	});

	const cap = (s: string) => s[0].toUpperCase() + s.slice(1);
	const difficultyBadge = { easy: 'green', medium: 'orange', hard: 'red' } as const;
</script>

<svelte:head>
	<title>{data.plan.code}, {data.student.name} | Training | Indy Center</title>
</svelte:head>

{#snippet phoneOutline()}
	{@render scenarioHeader()}
	{@render outlinePane()}
{/snippet}

{#snippet phoneScenario()}
	{@render scenarioHeader()}
	{@render scenarioPane()}
{/snippet}

{#snippet phoneResources()}
	{@render scenarioHeader()}
	{@render resourcesPane()}
{/snippet}

{#snippet scenarioHeader()}
	{#if data.scenario}
		<!-- Always shown, so the Scenario tab holds only events. -->
		<div class="border-b border-border px-4 py-3 text-sm">
			<p class="flex flex-wrap items-center gap-2 font-semibold text-foreground">
				{data.scenario.name}
				{#if data.scenario.difficulty}
					<Badge size="sm" variant="gray">{cap(data.scenario.difficulty)}</Badge>
				{/if}
			</p>
			{#if data.scenario.studentPosition && data.scenario.teacherPosition}
				<p class="text-muted-foreground">
					Student works {data.scenario.studentPosition}. You work {data.scenario.teacherPosition}.
				</p>
			{/if}
			{#if isLinkable(data.scenario.atctrainer)}
				<p>
					<Link href={data.scenario.atctrainer} target="_blank" rel="noopener noreferrer"
						>Open the ATCTrainer file<span class="sr-only"> (opens in a new tab)</span></Link
					>
				</p>
			{/if}
		</div>
	{/if}
{/snippet}

{#snippet outlineItem(item: OutlineEntry)}
	{#if item.body}<p class="pb-2">{item.body}</p>{/if}
	{#if item.resources.length > 0}
		<ul class="flex flex-col pb-2 text-sm">
			{#each item.resources as resource (resource.id)}
				<li>{@render resourceLink(resource)}</li>
			{/each}
		</ul>
	{/if}
	<TeacherNote note={item.teacherNote} class="mb-2" />
{/snippet}

{#snippet resourceLink(resource: { title: string; url: string })}
	{#if isLinkable(resource.url)}
		<Link
			href={resource.url}
			target="_blank"
			rel="noopener noreferrer"
			class="inline-flex min-h-11 items-center"
			>{resource.title}<span class="sr-only"> (opens in a new tab)</span></Link
		>
	{:else}
		{resource.title}
	{/if}
{/snippet}

{#snippet outlinePane()}
	<div class="px-4 py-3">
		{#if data.outline.length > 0}
			<Checklist
				items={data.outline}
				bind:checked
				numbered
				foldChecked
				aria-label="Outline"
				children={outlineItem as never}
			/>
		{:else}
			<EmptyState size="inline">This lesson plan has no outline.</EmptyState>
		{/if}
	</div>
{/snippet}

{#snippet scenarioPane()}
	<ol class="divide-y divide-border px-4 py-1 text-sm">
		{#each events as event (event.id)}
			<li class="flex flex-wrap items-baseline gap-x-3 gap-y-1 py-2">
				<Badge size="sm" variant={difficultyBadge[event.difficulty]}>{cap(event.difficulty)}</Badge>
				{#if event.callsign || event.aircraftType}
					<span class="font-mono text-foreground"
						>{event.callsign} <span class="text-muted-foreground">{event.aircraftType}</span></span
					>
				{/if}
				<span class="basis-full">{event.description}</span>
			</li>
		{/each}
	</ol>
{/snippet}

{#snippet resourcesPane()}
	<div class="px-4 py-3">
		{#if data.resources.length > 0}
			<ul class="flex flex-col gap-2 text-sm">
				{#each data.resources as resource (resource.id)}
					<li>
						{@render resourceLink(resource)}
						<TeacherNote note={resource.note} />
					</li>
				{/each}
			</ul>
		{:else}
			<EmptyState size="inline">This lesson plan has no resources.</EmptyState>
		{/if}
	</div>
{/snippet}

{#snippet tasksPane()}
	<section aria-labelledby="tasks" class="min-w-0 max-md:px-4 max-md:py-4">
		<Heading level={2} id="tasks" class="mb-3">Tasks</Heading>
		<TaskRows areas={data.areas} level={3} />
		<form
			method="POST"
			action="?/discard"
			class="mt-6"
			use:enhance={async ({ cancel }) => {
				const sure = await confirmAction({
					title: 'Discard this lesson?',
					message: 'Its grades and comments are deleted. Nothing is filed.',
					confirmLabel: 'Discard lesson',
					danger: true
				});
				if (!sure) return cancel();
				return async ({ result, update }) => {
					if (result.type === 'redirect') localStorage.removeItem(copyKey);
					await update();
				};
			}}
		>
			<Button type="submit" variant="danger">Discard this lesson</Button>
		</form>
	</section>
{/snippet}

<!-- The lesson bar, under the 64px site header. -->
<div class="sticky top-16 z-30 border-b border-border bg-card" bind:offsetHeight={barHeight}>
	<div class="mx-auto flex max-w-7xl items-center gap-2 px-4 py-2 sm:gap-4">
		<div class="min-w-0 flex-1">
			<Heading level={1} look={4} class="truncate"
				>{data.plan.code}<span class="max-sm:hidden">{' '}{data.plan.title}</span></Heading
			>
			<p class="truncate text-sm text-muted-foreground">
				<span class="max-sm:hidden"
					><Link href="/students/{data.student.cid}">{data.student.name}</Link> ·
				</span><span role="status" class={saveState === 'saved' ? 'max-sm:hidden' : undefined}
					>{statusText[saveState]}</span
				>
			</p>
		</div>
		<Timer
			label="Lesson time"
			started={data.draft.startedAt}
			planned={data.plan.time ?? undefined}
			class="sm:w-56"
		/>
		{#if data.scale.length > 0}
			<!-- In the bar, so it is on screen at every task. -->
			<Button variant="secondary" aria-haspopup="dialog" onclick={() => (grades = true)}
				><span><span class="max-sm:sr-only">Grading{' '}</span>Scale</span></Button
			>
		{/if}
	</div>
</div>

<Modal bind:open={grades} title="Grading Scale" size="lg">
	<dl class="flex flex-col gap-3">
		{#each data.scale as point (point.position)}
			<div>
				<dt class="flex items-center gap-2 font-semibold text-foreground">
					{#if point.number !== null}<span class="font-mono">{point.number}</span>{/if}
					{point.label}
					{#if point.position === data.minimumPosition}<Badge size="sm">Minimum</Badge>{/if}
				</dt>
				<dd class="text-sm">{point.description}</dd>
			</div>
		{/each}
		<div>
			<dt class="flex items-center gap-2 font-semibold text-foreground">
				<span class="font-mono">N/O</span>Not observed
			</dt>
			<dd class="text-sm">The lesson gave no chance to grade it. Not counted in averages.</dd>
		</div>
	</dl>
</Modal>

{#if saveState === 'stale' || restored || data.changes.length > 0}
	<div class="mx-auto flex max-w-7xl flex-col gap-3 px-4 pt-4">
		{#if saveState === 'stale'}
			<Alert level="danger">{STALE_DRAFT}</Alert>
		{/if}
		{#if restored}
			<Alert level="info" dismissible ondismiss={() => (restored = false)}>
				Restored changes from this browser that hadn’t been saved.
			</Alert>
		{/if}
		{#if data.changes.length > 0}
			<Alert level="info" title="This lesson plan was edited after the lesson started.">
				<ul class="list-disc pl-5">
					{#each data.changes as change (change)}<li>{change}</li>{/each}
				</ul>
			</Alert>
		{/if}
	</div>
{/if}

{#if wide.current}
	<div
		class="mx-auto grid max-w-7xl grid-cols-[minmax(0,2fr)_minmax(0,3fr)] items-start gap-6 px-4 py-6"
	>
		<aside
			aria-label="Lesson plan"
			class="sticky overflow-y-auto rounded-lg border border-border bg-card"
			style="top: calc(4rem + {barHeight}px + 1.5rem); max-height: calc(100dvh - 4rem - {barHeight}px - 3rem)"
		>
			{@render scenarioHeader()}
			<ContentTabs label="Lesson plan" items={paneTabs} bind:selected />
		</aside>
		{@render tasksPane()}
	</div>
{:else}
	<!-- Where the tabs start, for their scroll places. -->
	<div bind:this={tabsStart}></div>
	<ContentTabs
		label="Lesson"
		items={phoneTabs}
		bind:selected
		stickyTop="calc(4rem + {barHeight}px)"
		class="pb-6"
	/>
{/if}
