<script lang="ts">
	import { onMount, tick, untrack } from 'svelte';
	import { MediaQuery } from 'svelte/reactivity';
	import { deserialize, enhance } from '$app/forms';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import {
		Alert,
		Badge,
		Button,
		Checklist,
		ContentTabs,
		EmptyState,
		Field,
		Fieldset,
		FilterChip,
		Heading,
		Link,
		Modal,
		Radio,
		Textarea,
		Timer,
		confirmAction
	} from '@indy-center/centerline-svelte';
	import { studentLink } from '$lib/card-page';
	import TaskRows from '$lib/components/lessons/TaskRows.svelte';
	import TeacherNote from '$lib/components/lessons/TeacherNote.svelte';
	import { isLinkable, type TaskArea, type TaskRow } from '$lib/components/lessons/task-rows';
	import {
		REASONS,
		REASON_LABELS,
		alreadyPassed,
		giveMark,
		gradedCount,
		gradedTasks,
		isBelowMinimum,
		markOf,
		markRest,
		outstandingItems,
		setAll,
		setAllChanges,
		type Grades,
		type Reason
	} from '$lib/grading';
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
	let grades = $state<Grades>(untrack(() => data.draft.content.grades));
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
			grades = content.grades;
			restored = true;
		} else if (copy) {
			localStorage.removeItem(copyKey);
		}
	});

	// Each tick, grade, reason and comment is saved as it changes.
	$effect(() => {
		const content = parseDraftContent({
			outline: $state.snapshot(checked),
			grades: $state.snapshot(grades)
		});
		if (!content || sameContent(content, lastContent)) return;
		lastContent = content;
		untrack(() => saver.change(content));
	});

	// Grading: only with a scale to grade on. Every rule is `$lib/grading`'s.
	const canGrade = $derived(data.scale.length > 0);
	const graded = $derived(gradedTasks(data.tasks));
	const taskByRow = $derived(new Map(data.tasks.map((t) => [t.rowId, t])));
	const minimum = $derived(data.scale.find((p) => p.position === data.minimumPosition) ?? null);
	const repeat = $derived(data.earlier.repeat);
	const outstanding = $derived(
		outstandingItems(data.tasks, grades, data.earlier, data.minimumPosition).length
	);
	const countText = $derived(
		`${gradedCount(graded, grades)} of ${graded.length} graded` +
			(repeat ? ` · ${outstanding} outstanding ${outstanding === 1 ? 'item' : 'items'}` : '')
	);
	let showPassed = $state(true);
	// Met in an earlier lesson and not marked now: a task marked with the chip on stays in view.
	const passed = $derived(alreadyPassed(data.tasks, grades, data.earlier));
	const hiddenRows = $derived(showPassed ? new Set<string>() : new Set(passed.map((t) => t.rowId)));
	const areas = $derived<TaskArea[]>(
		data.areas.flatMap((area) => {
			const rows = area.rows.filter((row) => !hiddenRows.has(row.id));
			if (rows.length === 0) return [];
			const inArea = graded.filter((t) => area.rows.some((row) => row.id === t.rowId));
			const count =
				canGrade && inArea.length > 0
					? `${gradedCount(inArea, grades)} of ${inArea.length} graded`
					: null;
			return [{ ...area, rows, count }];
		})
	);

	const NOT_OBSERVED = 'not-observed';

	/** A task's radios' value: the point's place as text, or not observed. */
	function markValue(taskId: string): string | undefined {
		const mark = grades.marks[taskId];
		if (mark === undefined) return undefined;
		return mark === NOT_OBSERVED ? NOT_OBSERVED : String(mark.position);
	}

	function giveValue(taskId: string, value: string | undefined) {
		if (value === undefined) return;
		const point = data.scale.find((p) => String(p.position) === value);
		const mark = value === NOT_OBSERVED ? NOT_OBSERVED : point ? markOf(point) : null;
		if (mark) grades = giveMark(grades, taskId, mark, data.minimumPosition);
	}

	function setReason(taskId: string, reason: string | undefined) {
		if (reason && (REASONS as readonly string[]).includes(reason)) {
			grades.reasons[taskId] = reason as Reason;
		}
	}

	function setComment(taskId: string, text: string) {
		if (text === '') delete grades.comments[taskId];
		else grades.comments[taskId] = text;
	}

	// Comment boxes opened with "Add a comment", by task id: they stay open while emptied.
	let commenting = $state<Record<string, boolean>>({});

	async function addComment(taskId: string) {
		commenting[taskId] = true;
		await tick();
		document.getElementById(`comment-${taskId}`)?.focus();
	}

	async function setAllToMinimum() {
		if (!minimum) return;
		const changes = setAllChanges(data.tasks, grades, minimum, data.earlier);
		if (changes > 0) {
			const sure = await confirmAction({
				title: `Set all to ${minimum.label}?`,
				message: `${changes} ${changes === 1 ? 'task' : 'tasks'} already graded or marked not observed will change to ${minimum.label}. Comments are kept; reasons are cleared.`,
				confirmLabel: `Set all to ${minimum.label}`
			});
			if (!sure) return;
		}
		grades = setAll(data.tasks, grades, minimum, data.earlier);
	}

	function markTheRest() {
		grades = markRest(data.tasks, grades, data.earlier);
	}

	const finishHref = $derived(`/teach/lesson/${data.draft.id}/finish`);

	/**
	 * To Finish once the server has every change, so it opens at the draft's
	 * latest revision and grades. Read afresh: hovering the button may already
	 * have loaded Finish as the draft was before the last save.
	 */
	async function finish(event: MouseEvent) {
		event.preventDefault();
		// A grade just given reaches the saver in an effect.
		await tick();
		await saver.settle();
		await goto(finishHref, { invalidateAll: true });
	}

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
	let scaleOpen = $state(false);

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
				{#if event.difficulty}
					<Badge size="sm" variant={difficultyBadge[event.difficulty]}
						>{cap(event.difficulty)}</Badge
					>
				{/if}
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

{#snippet gradeControls(row: TaskRow)}
	{@const task = taskByRow.get(row.id)}
	{#if task && canGrade && graded.includes(task)}
		{@const below = isBelowMinimum(grades.marks[task.id], data.minimumPosition)}
		<div class="flex min-w-0 flex-col gap-3">
			<!-- Centerline's own radios, in a row: the arrow keys move along it. -->
			<Fieldset legend="Grade" inline aria-label="Grade, {task.name}">
				{#each data.scale as point (point.position)}
					<Radio
						label={point.label}
						name="grade-{task.id}"
						value={String(point.position)}
						group={markValue(task.id)}
						onchange={(e) => giveValue(task.id, e.currentTarget.value)}
					/>
				{/each}
				<Radio
					label="Not observed"
					name="grade-{task.id}"
					value={NOT_OBSERVED}
					group={markValue(task.id)}
					onchange={(e) => giveValue(task.id, e.currentTarget.value)}
				/>
			</Fieldset>
			{#if below}
				<Fieldset legend="Reason" required inline aria-label="Reason (required), {task.name}">
					{#each REASONS as reason (reason)}
						<Radio
							label={REASON_LABELS[reason]}
							name="reason-{task.id}"
							value={reason}
							group={grades.reasons[task.id]}
							onchange={(e) => setReason(task.id, e.currentTarget.value)}
						/>
					{/each}
				</Fieldset>
			{/if}
			{#if below || commenting[task.id] || grades.comments[task.id]}
				<Field label="Comment" required={below} id="comment-{task.id}">
					{#snippet children(control)}
						<Textarea
							{...control}
							aria-label="Comment, {task.name}"
							rows={2}
							bind:value={() => grades.comments[task.id] ?? '', (text) => setComment(task.id, text)}
						/>
					{/snippet}
				</Field>
			{:else}
				<button
					type="button"
					class="min-h-11 cursor-pointer self-start text-sm text-link underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-ring"
					onclick={() => addComment(task.id)}
					>Add a comment<span class="sr-only">{' '}on {task.name}</span></button
				>
			{/if}
		</div>
	{/if}
{/snippet}

{#snippet tasksPane()}
	<section aria-labelledby="tasks" class="min-w-0 max-md:px-4 max-md:py-4">
		<div class="mb-3 flex flex-wrap items-center gap-x-4 gap-y-2">
			<Heading level={2} id="tasks">Tasks</Heading>
			{#if canGrade && graded.length > 0}
				<span class="text-sm text-muted-foreground">{countText}</span>
				{#if repeat}
					<FilterChip bind:pressed={showPassed} count={passed.length} class="ml-auto"
						>Already passed</FilterChip
					>
				{/if}
				{#if minimum}
					<Button
						variant="secondary"
						size="sm"
						class={repeat ? undefined : 'sm:ml-auto'}
						onclick={setAllToMinimum}>Set all to {minimum.label}</Button
					>
				{/if}
			{/if}
		</div>
		<TaskRows {areas} level={3} children={gradeControls} />
		<!-- One row; on a phone it wraps in this order. Discard sits at the far end. -->
		<div class="mt-6 flex flex-wrap items-center gap-3">
			<Button href={finishHref} onclick={finish}>Finish</Button>
			{#if canGrade && graded.length > 0}
				<Button variant="secondary" onclick={markTheRest}>Mark the rest not observed</Button>
			{/if}
			<form
				method="POST"
				action="?/discard"
				class="sm:ml-auto"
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
				<!-- Centerline 0.4 has no outlined danger variant: the secondary button, in the danger colour. -->
				<Button
					type="submit"
					variant="secondary"
					class="border-destructive! text-destructive! hover:bg-destructive/10!"
					>Discard this lesson</Button
				>
			</form>
		</div>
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
					><Link href={studentLink(data.student.cid, data.student.key)}>{data.student.name}</Link
					>{' '}·{' '}</span
				><span role="status" class={saveState === 'saved' ? 'max-sm:hidden' : undefined}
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
			<Button variant="secondary" aria-haspopup="dialog" onclick={() => (scaleOpen = true)}
				><span><span class="max-sm:sr-only">Grading{' '}</span>Scale</span></Button
			>
		{/if}
		<Button href={finishHref} onclick={finish}>Finish</Button>
	</div>
</div>

<Modal bind:open={scaleOpen} title="Grading Scale" size="lg">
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
	<!-- Each tab keeps its own scroll place: ContentTabs does it. -->
	<ContentTabs
		label="Lesson"
		items={phoneTabs}
		bind:selected
		stickyTop="calc(4rem + {barHeight}px)"
		class="pb-6"
	/>
{/if}
