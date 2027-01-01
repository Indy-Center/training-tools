<script lang="ts">
	import {
		Alert,
		Badge,
		EmptyState,
		Field,
		FilterChip,
		Link,
		Member,
		Select,
		Table,
		Th,
		Time
	} from '@indy-center/centerline-svelte';
	import type { RemovalReasonChoice } from '$lib/card-page';
	import { findCourse } from '$lib/courses';
	import { STATUS_COLORS, STATUS_LABELS, notificationLabel } from '$lib/enrollment-status';
	import {
		allStatuses,
		countByStatus,
		filterRows,
		groupByCourse,
		SHEET_STATUSES,
		type LeftRosterRow,
		type WaitlistRow
	} from '$lib/waitlist';
	import LeftTheRoster from './LeftTheRoster.svelte';
	import TeacherCell from './TeacherCell.svelte';
	import VatusaCourseCell from './VatusaCourseCell.svelte';

	/**
	 * Every request staff are still working, as a sheet: filters, then one group
	 * of rows per course. A table from `md` up; below it a stacked list, a card
	 * per course. Each row's actions are only what its offers allow.
	 *
	 * Only rendered for someone with `training:students:manage`, and the rows
	 * only ever reach the browser for them, which is the load's job, not this
	 * component's.
	 */
	let {
		rows: all,
		leftTheRoster,
		vatusaKeySet,
		removalReasons,
		form
	}: {
		rows: WaitlistRow[];
		/** Requests in their restore window, for the Left the roster group. */
		leftTheRoster: LeftRosterRow[];
		/** Whether VATUSA can be asked to assign a course, or only the card dated. */
		vatusaKeySet: boolean;
		/** What Remove asks for. */
		removalReasons: RemovalReasonChoice[];
		form: { sheetError?: string; sheetDone?: string; sheetNote?: string | null } | null | undefined;
	} = $props();

	/** Which statuses are showing, and which course; everything to begin with. */
	let statuses = $state(allStatuses());
	let course = $state('');

	/** Whether a form on the sheet is working, shared so every button waits for it. */
	let busy = $state(false);

	const rows = $derived(filterRows(all, { statuses, course }));
	const groups = $derived(
		groupByCourse(rows).map((group) => ({
			...group,
			name: findCourse(group.code)?.name ?? group.code
		}))
	);
	const counts = $derived(countByStatus(all));
	const courses = $derived([...new Set(all.map((row) => row.course))]);
	const showing = $derived(`Students: ${rows.length} of ${all.length} showing`);

	/** Columns in the table, for the rows that span them. */
	const COLUMNS = 6;

	/** The request's own page, by its card; the controller's page for a request with none. */
	function requestHref(row: WaitlistRow) {
		return row.issueKey
			? `/students/${row.cid}/enrollments/${row.issueKey}`
			: `/students/${row.cid}`;
	}
</script>

{#snippet who(row: WaitlistRow)}
	<Member name={row.name} href={requestHref(row)} />
	<div class="mt-0.5 font-mono text-xs font-normal text-muted-foreground">{row.cid}</div>
	{#if row.keptInLineBy}
		<p class="mt-1 text-xs font-normal text-info">Kept in line by {row.keptInLineBy}</p>
	{:else if row.mayKeepInLine}
		<p class="mt-1 text-xs font-normal text-warning">Off the home roster</p>
	{/if}
{/snippet}

<!-- The lesson a gradesheet student in training is on, in place of the status. -->
{#snippet stage(row: WaitlistRow)}
	<span class="inline-flex flex-wrap items-center gap-x-2 gap-y-1 whitespace-nowrap">
		{#if row.lesson}
			<Badge size="sm" pill><span class="sr-only">Lesson </span>{row.lesson.code}</Badge>
			{#if row.lesson.repeat}<Badge size="sm" pill variant="orange">Repeat</Badge>{/if}
		{:else}
			<Badge size="sm" pill variant={STATUS_COLORS[row.status]}>{STATUS_LABELS[row.status]}</Badge>
			{#if row.position !== null}
				<span class="font-mono text-xs text-muted-foreground">#{row.position}</span>
			{/if}
		{/if}
	</span>
{/snippet}

<!-- How they asked to be reached, as a way to reach them where there is one. -->
{#snippet contact(row: WaitlistRow)}
	{#if row.contactEmail}
		<Link href="mailto:{row.contactEmail}">{row.contactEmail}</Link>
	{:else if row.contactDiscordId}
		<Link
			href="https://discord.com/users/{row.contactDiscordId}"
			target="_blank"
			rel="noopener noreferrer">Discord<span class="sr-only"> (opens in a new tab)</span></Link
		>
	{:else}
		{notificationLabel(row.notificationPreference)}
	{/if}
{/snippet}

{#if form?.sheetError}
	<Alert level="danger" class="mb-6">{form.sheetError}</Alert>
{:else if form?.sheetDone}
	<Alert level="success" class="mb-6">{form.sheetDone}</Alert>
	{#if form.sheetNote}<Alert level="info" class="mb-6">{form.sheetNote}</Alert>{/if}
{/if}

{#if !vatusaKeySet}
	<Alert level="caution" class="mb-6">
		No VATUSA API key is set, so courses cannot be assigned on VATUSA from here and passes are not
		picked up automatically. The buttons still date the card.
	</Alert>
{/if}

<div class="mb-4 flex flex-wrap items-end gap-2">
	<div role="group" aria-label="Statuses" class="flex flex-wrap gap-2">
		{#each SHEET_STATUSES as status (status)}
			<FilterChip bind:pressed={statuses[status]} count={counts[status]}
				>{STATUS_LABELS[status]}</FilterChip
			>
		{/each}
	</div>
	<Field label="Course" class="ml-auto">
		{#snippet children(control)}
			<Select {...control} bind:value={course}>
				<option value="">All courses</option>
				{#each courses as code (code)}
					<option value={code}>{code}</option>
				{/each}
			</Select>
		{/snippet}
	</Field>
</div>
<p role="status" class="sr-only">{showing}</p>

{#if rows.length === 0}
	<p class="mb-3 text-sm text-muted-foreground">{showing}</p>
	<EmptyState size="inline">
		{all.length === 0 ? 'Nobody has an open request.' : 'Nothing matches these filters.'}
	</EmptyState>
{:else}
	<div class="hidden md:block">
		<!-- `relative`, so screen-reader-only text in a row scrolls with it, not out of the page. -->
		<Table class="relative">
			{#snippet caption()}{showing}{/snippet}
			<thead>
				<tr>
					<Th scope="col">Student</Th>
					<Th scope="col">Status</Th>
					<Th scope="col">Since</Th>
					<Th scope="col">Contact</Th>
					<Th scope="col">VATUSA course</Th>
					<Th scope="col">Teacher</Th>
				</tr>
			</thead>
			{#each groups as group (group.code)}
				<tbody>
					<tr>
						<Th scope="rowgroup" colspan={COLUMNS}>
							{group.name}
							<span class="ml-1 font-mono text-xs font-normal text-muted-foreground"
								>{group.code}</span
							>
							<span class="ml-2 text-xs font-normal text-muted-foreground">{group.rows.length}</span
							>
						</Th>
					</tr>
					{#each group.rows as row (row.id)}
						<tr>
							<Th scope="row">{@render who(row)}</Th>
							<td>{@render stage(row)}</td>
							<td class="whitespace-nowrap"><Time value={row.waitlistedAt} show="date" /></td>
							<td>{@render contact(row)}</td>
							<td><VatusaCourseCell {row} bind:busy /></td>
							<td><TeacherCell {row} {removalReasons} bind:busy /></td>
						</tr>
						<!-- Part of the row above, with no line between. Only while waiting, when it decides the teacher. -->
						{#if row.availability && row.status === 'waitlist'}
							<tr data-continues>
								<td colspan={COLUMNS} class="whitespace-pre-line text-muted-foreground">
									Availability: <span class="text-foreground-soft">{row.availability}</span>
								</td>
							</tr>
						{/if}
					{/each}
				</tbody>
			{/each}
		</Table>
	</div>

	<div class="md:hidden">
		<p class="mb-3 text-sm text-muted-foreground">{showing}</p>
		{#each groups as group (group.code)}
			<section class="mb-6 rounded-lg border border-border bg-card" aria-label={group.name}>
				<p class="px-4 py-3 font-semibold text-foreground">
					{group.name}
					<span class="font-mono text-xs font-normal text-muted-foreground">{group.code}</span>
				</p>
				<ul class="divide-y divide-border border-t border-border">
					{#each group.rows as row (row.id)}
						<li class="flex flex-col gap-2 px-4 py-4 text-sm">
							<div class="flex items-start justify-between gap-2">
								<div>{@render who(row)}</div>
								{@render stage(row)}
							</div>
							<p class="text-muted-foreground">
								Since <Time value={row.waitlistedAt} show="date" />. {@render contact(row)}.
								{#if row.availability && row.status === 'waitlist'}
									<span class="whitespace-pre-line">{row.availability}</span>
								{/if}
							</p>
							{#if row.exam}<div><VatusaCourseCell {row} bind:busy /></div>{/if}
							<TeacherCell {row} {removalReasons} bind:busy />
						</li>
					{/each}
				</ul>
			</section>
		{/each}
	</div>
{/if}

<!-- Below the sheet, sharing its banner and busy state. -->
{#if leftTheRoster.length > 0}
	<LeftTheRoster rows={leftTheRoster} bind:busy />
{/if}
