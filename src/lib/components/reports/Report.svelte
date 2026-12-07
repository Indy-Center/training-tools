<script lang="ts">
	/**
	 * Averages, reasons and times, for a course (`/stats/courses/[code]`) or for
	 * one student (a request's page): `$lib/course-report`'s, drawn. The course
	 * also gets the tasks most often below the minimum at first.
	 */
	import { Icon, Panel, Table, Th } from '@indy-center/centerline-svelte';
	import { mdiChevronDown, mdiChevronRight } from '@mdi/js';
	import { REASONS, REASON_LABELS } from '$lib/grading';
	import type { AverageRow, Report } from '$lib/course-report';
	import Dumbbell from './Dumbbell.svelte';

	let { report, student = false }: { report: Report; student?: boolean } = $props();

	let open = $state<Record<string, boolean>>({});

	const twoPlaces = (v: number | null) => (v === null ? '–' : v.toFixed(2));
	/** Minutes as "1:05", hours and minutes. */
	const minutes = (m: number | null) =>
		m === null
			? '–'
			: `${Math.floor(Math.round(m) / 60)}:${String(Math.round(m) % 60).padStart(2, '0')}`;
	const PAD = ['', 'pl-3', 'pl-6', 'pl-9', 'pl-16'];

	/** Course, modules and lesson plans always; a plan's task groups and a group's tasks when opened. */
	const rows = $derived.by(() => {
		const out: AverageRow[] = [];
		const add = (row: AverageRow) => {
			out.push(row);
			if (row.depth < 2 || open[row.key]) row.children.forEach(add);
		};
		add(report.averages);
		return out;
	});
	const share = (row: AverageRow) =>
		row.summary.grades ? (row.summary.below / row.summary.grades) * 100 : 0;
	/** One scale for every row shown: up to the next ten percent. */
	const top = $derived(Math.max(10, Math.ceil(Math.max(0, ...rows.map(share)) / 10) * 10));

	/** Every row is a share of its own planned time, on one scale that holds the longest. */
	const longest = $derived(
		Math.max(
			2,
			...report.times
				.filter((r) => r.planned)
				.map((r) => Math.max(r.total ?? 0, r.first ?? 0) / r.planned!)
		)
	);
</script>

{#snippet key(first: string, second: string, tick: string)}
	<p class="mb-3 flex flex-wrap items-center gap-x-5 gap-y-1 text-sm text-muted-foreground">
		<span class="inline-flex items-center gap-2"
			><span class="size-2.5 rounded-full border-2 border-muted-foreground"></span>{first}</span
		>
		<span class="inline-flex items-center gap-2"
			><span class="size-2.5 rounded-full bg-link"></span>{second}</span
		>
		<span class="inline-flex items-center gap-2"
			><span class="h-4 w-px bg-muted-foreground"></span>{tick}</span
		>
	</p>
{/snippet}

<Panel title="Averages" level={2}>
	<Table>
		{#snippet caption()}{student
				? 'This student’s grades, not observed left out'
				: 'Every grade, not observed left out'}{/snippet}
		<thead>
			<tr>
				<Th scope="col">Lesson plan, group or task</Th>
				<Th scope="col">First</Th>
				<Th scope="col">Latest</Th>
				<Th scope="col">Grades</Th>
				<Th scope="col">Below the minimum at first</Th>
			</tr>
		</thead>
		<tbody>
			{#each rows as row (row.key)}
				<tr>
					<Th scope="row">
						<span
							class={[
								'inline-flex min-w-48 items-center gap-1',
								PAD[row.depth],
								row.depth > 1 && 'font-normal'
							]}
						>
							{#if row.depth >= 2 && row.children.length}
								<button
									type="button"
									class="inline-flex min-h-6 cursor-pointer items-center gap-1 text-left text-link focus-visible:outline-2 focus-visible:outline-ring"
									aria-expanded={!!open[row.key]}
									onclick={() => (open[row.key] = !open[row.key])}
									><Icon
										path={open[row.key] ? mdiChevronDown : mdiChevronRight}
									/>{row.label}</button
								>
							{:else}{row.label}{/if}
						</span>
					</Th>
					<td class="tabular-nums">{twoPlaces(row.summary.first)}</td>
					<td class="tabular-nums">{twoPlaces(row.summary.latest)}</td>
					<td class="tabular-nums">{row.summary.grades}</td>
					<!-- The bar's values are written beside it, so it needs no tooltip. -->
					<td class="whitespace-nowrap tabular-nums">
						<span class="flex items-center gap-3">
							<span class="h-2 w-24 shrink-0" aria-hidden="true"
								><span class="block h-2 rounded-r bg-link" style:width="{(share(row) / top) * 100}%"
								></span></span
							>
							<span
								>{Math.round(share(row))}%
								<span class="text-muted-foreground">({row.summary.below})</span></span
							>
						</span>
					</td>
				</tr>
			{/each}
		</tbody>
	</Table>
</Panel>

{#if !student && report.mostOftenBelow.length}
	<Panel title="Most often below the minimum at first" level={2}>
		<Table>
			{#snippet caption()}Tasks with five or more students{/snippet}
			<thead>
				<tr>
					<Th scope="col">Task</Th>
					<Th scope="col">Below</Th>
					<Th scope="col">Usual reason</Th>
				</tr>
			</thead>
			<tbody>
				{#each report.mostOftenBelow as below (below.task)}
					<tr>
						<Th scope="row">{below.task}</Th>
						<td class="whitespace-nowrap">{below.below} of {below.students}</td>
						<td>{below.reason ? REASON_LABELS[below.reason] : '–'}</td>
					</tr>
				{/each}
			</tbody>
		</Table>
	</Panel>
{/if}

<Panel title="Reasons" level={2}>
	<Table>
		{#snippet caption()}Grades below the minimum, every attempt{/snippet}
		<thead>
			<tr>
				<Th scope="col">Lesson plan</Th>
				{#each REASONS as reason (reason)}<Th scope="col">{REASON_LABELS[reason]}</Th>{/each}
				<Th scope="col">All</Th>
			</tr>
		</thead>
		<tbody>
			{#each report.reasons as row (row.label)}
				<tr>
					<Th scope="row">{row.label}</Th>
					{#each REASONS as reason (reason)}
						<td class="tabular-nums">{row.counts[reason] || '–'}</td>
					{/each}
					<td class="tabular-nums">{row.all || '–'}</td>
				</tr>
			{/each}
		</tbody>
	</Table>
</Panel>

<Panel title="Times" level={2}>
	{@render key(
		student ? 'First lesson' : 'Average first lesson',
		student ? 'Total, with repeats' : 'Average total, with repeats',
		'Planned'
	)}
	<Table>
		{#snippet caption()}Modules and the course count only students who passed the whole of them{/snippet}
		<thead>
			<tr>
				<Th scope="col">Lesson plan</Th>
				<Th scope="col">Against planned</Th>
				<Th scope="col">Planned</Th>
				<Th scope="col">First</Th>
				<Th scope="col">Total</Th>
				<Th scope="col">Students</Th>
			</tr>
		</thead>
		<tbody>
			{#each report.times as row (row.label)}
				<tr>
					<Th scope="row">
						<span class={['inline-block min-w-48', PAD[row.depth], row.depth > 1 && 'font-normal']}
							>{row.label}</span
						>
					</Th>
					<td>
						{#if row.planned}
							<Dumbbell
								a={row.first}
								b={row.total}
								min={0}
								max={row.planned * longest}
								tick={row.planned}
								labels={['first lesson', 'total', 'planned']}
								format={minutes}
							/>
						{/if}
					</td>
					<td class="tabular-nums">{minutes(row.planned)}</td>
					<td class="tabular-nums">{minutes(row.first)}</td>
					<td class="tabular-nums">{minutes(row.total)}</td>
					<td class="tabular-nums">{row.students}</td>
				</tr>
			{/each}
		</tbody>
	</Table>
</Panel>
