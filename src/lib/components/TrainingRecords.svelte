<script lang="ts">
	import { untrack } from 'svelte';
	import {
		Alert,
		Badge,
		Button,
		DescriptionList,
		EmptyState,
		Icon,
		Link,
		Modal,
		Pagination,
		Panel,
		Prose,
		Text,
		Time,
		formatDuration
	} from '@indy-center/centerline-svelte';
	import { mdiFormatListChecks, mdiOpenInNew } from '@mdi/js';
	import {
		EXAM_PILL,
		dayText,
		typesText,
		vatusaControllerUrl,
		type RecordsLead,
		type TrainingRecordRow
	} from '$lib/training-records';

	/**
	 * VATUSA training records, ten to a page, newest first as given. A record
	 * filed through gradesheets shows as its lesson and opens the gradesheet;
	 * any other opens in a popup. `records` null: VATUSA can't be read.
	 */
	let {
		records,
		person = 'instructor',
		lead = null,
		empty = 'No training records on VATUSA.',
		class: cls = ''
	}: {
		records: TrainingRecordRow[] | null;
		/** Who each row names: the instructor (a student's page) or the student (a teacher's). */
		person?: 'instructor' | 'student';
		/** What a narrowed list is narrowed to: the line under the title. */
		lead?: RecordsLead | null;
		empty?: string;
		class?: string;
	} = $props();

	const PER_PAGE = 10;
	let page = $state(1);
	const pageCount = $derived(Math.ceil((records?.length ?? 0) / PER_PAGE));
	const shown = $derived((records ?? []).slice((page - 1) * PER_PAGE, page * PER_PAGE));

	let viewing = $state<TrainingRecordRow | null>(null);
	let open = $state(false);
	const view = (record: TrainingRecordRow) => {
		viewing = record;
		open = true;
	};

	const named = (record: TrainingRecordRow) =>
		person === 'student' ? record.student.name : record.instructor;
	const duration = (minutes: number | null) =>
		minutes === null ? null : formatDuration(minutes, 'short');

	// Keeps the tallest page's height, so a shorter page doesn't move what's
	// below; a new width rewraps the rows, so it starts again from the page shown.
	let height = $state(0);
	let width = $state(0);
	let tallest = $state(0);
	$effect(() => {
		if (height > tallest) tallest = height;
	});
	$effect(() => {
		void width;
		tallest = untrack(() => height);
	});
</script>

{#snippet day(record: TrainingRecordRow)}
	<Time value={record.day} show="date" />, <Time value={record.at} zone="zulu" />
{/snippet}

{#snippet exam(record: TrainingRecordRow)}
	{#if record.exam}
		<Badge size="sm" pill variant={EXAM_PILL[record.exam].variant}>
			{EXAM_PILL[record.exam].label}
		</Badge>
	{/if}
{/snippet}

<Panel title="Training records" level={2} flush class={cls}>
	{#snippet icon()}<Icon path={mdiFormatListChecks} />{/snippet}
	{#if lead}
		<Text size="small" class="border-b border-border px-4 py-3">
			On {typesText(lead.types)} positions, from <Time value={lead.from} show="date" />{#if lead.to}
				{' '}to <Time value={lead.to} show="date" />{/if}.
		</Text>
	{/if}
	{#if records === null}
		<div class="px-4 py-4">
			<Alert level="caution">VATUSA's records can't be read right now.</Alert>
		</div>
	{:else if records.length === 0}
		<EmptyState size="inline" class="px-4 py-6">{empty}</EmptyState>
	{:else}
		<div style:min-height={tallest ? `${tallest}px` : undefined}>
			<ul class="divide-y divide-border" bind:clientHeight={height} bind:clientWidth={width}>
				{#each shown as record (record.id)}
					<li class="flex flex-wrap items-start justify-between gap-x-4 gap-y-1 px-4 py-3">
						<div class="flex min-w-0 flex-col gap-1">
							<div class="flex flex-wrap items-center gap-x-3 gap-y-1">
								<span class="text-muted-foreground">{@render day(record)}</span>
								{#if record.lesson}
									<span class="font-semibold">
										<span class="font-mono text-sm">{record.lesson.plan}</span>
										{record.lesson.title}
									</span>
									{#if record.lesson.result}
										<Badge size="sm" variant={record.lesson.result.variant}>
											{record.lesson.result.label}
										</Badge>
									{/if}
								{:else}
									<span class="font-mono">{record.position}</span>
								{/if}
								{@render exam(record)}
							</div>
							<Text size="small">
								{[
									named(record),
									duration(record.minutes),
									record.location,
									record.score === null ? null : `Progress ${record.score} of 5`
								]
									.filter(Boolean)
									.join(' · ')}
							</Text>
						</div>
						{#if record.lesson}
							<Button size="sm" variant="secondary" href="/gradesheets/{record.lesson.id}">
								Gradesheet<span class="sr-only"
									>, {record.lesson.plan}, <Time value={record.day} show="date" /></span
								>
							</Button>
						{:else}
							<Button size="sm" variant="secondary" onclick={() => view(record)}>
								View<span class="sr-only"
									>, {record.position}, <Time value={record.day} show="date" /></span
								>
							</Button>
						{/if}
					</li>
				{/each}
			</ul>
		</div>
		<Pagination
			bind:page
			{pageCount}
			label="Training record pages"
			class="justify-center border-t border-border px-4 py-3"
		/>
	{/if}
</Panel>

<Modal
	bind:open
	title={viewing ? `${viewing.position}, ${dayText(viewing.day, new Date())}` : 'Training record'}
	size="lg"
>
	{#if viewing}
		<div class="flex flex-col gap-4">
			{#if viewing.exam}<div>{@render exam(viewing)}</div>{/if}
			<DescriptionList>
				<div>
					<dt>Session</dt>
					<dd>{@render day(viewing)}</dd>
				</div>
				<div>
					<dt>Position</dt>
					<dd class="font-mono">{viewing.position}</dd>
				</div>
				<div>
					<dt>{person === 'student' ? 'Student' : 'Instructor'}</dt>
					<dd>{named(viewing)}</dd>
				</div>
				<div>
					<dt>Duration</dt>
					<dd>{duration(viewing.minutes) ?? 'Not given'}</dd>
				</div>
				<div>
					<dt>Location</dt>
					<dd>{viewing.location ?? 'Not given'}</dd>
				</div>
				<div>
					<dt>Progress</dt>
					<dd>{viewing.score === null ? 'Not given' : `${viewing.score} of 5`}</dd>
				</div>
				<div>
					<dt>Facility</dt>
					<dd>{viewing.facility}</dd>
				</div>
			</DescriptionList>
			<div>
				<Text size="small" class="mb-1 font-medium">Notes</Text>
				<!-- {@html} is safe here: the server cleans VATUSA's notes to its own few tags (cleanCtrsNotes). -->
				<Prose as="div" class="max-w-none">{@html viewing.notes}</Prose>
			</div>
		</div>
	{/if}
	{#snippet actions()}
		<Link
			href="{vatusaControllerUrl(viewing?.student.cid ?? '')}#training"
			target="_blank"
			rel="noopener noreferrer"
			class="mr-auto inline-flex items-center gap-1 self-center"
		>
			Training records on VATUSA (new tab)<Icon path={mdiOpenInNew} />
		</Link>
		<Button variant="secondary" onclick={() => (open = false)}>Close</Button>
	{/snippet}
</Modal>
