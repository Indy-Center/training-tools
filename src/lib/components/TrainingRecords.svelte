<script lang="ts">
	import {
		Alert,
		Badge,
		Button,
		DescriptionList,
		EmptyState,
		Icon,
		Link,
		Modal,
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
	import PagedList from '$lib/components/PagedList.svelte';

	/**
	 * VATUSA training records and gradesheets, ten to a page, newest first as
	 * given. A gradesheet shows as its lesson and opens the gradesheet, when
	 * the viewer may read it; any other record opens in a popup. `records`
	 * null, or `readable` false: VATUSA can't be read, and any rows given are
	 * gradesheets, listed under the line saying so.
	 */
	let {
		records,
		readable = true,
		person = 'instructor',
		lead = null,
		empty = 'No training records on VATUSA.',
		class: cls = ''
	}: {
		records: TrainingRecordRow[] | null;
		readable?: boolean;
		/** Who each row names: the instructor (a student's page) or the student (a teacher's). */
		person?: 'instructor' | 'student';
		/** What a narrowed list is narrowed to: the line under the title. */
		lead?: RecordsLead | null;
		empty?: string;
		class?: string;
	} = $props();

	const PER_PAGE = 10;
	const unreadable = $derived(records === null || !readable);
	const rows = $derived(records ?? []);

	let viewing = $state<TrainingRecordRow | null>(null);
	let open = $state(false);
	const view = (record: TrainingRecordRow) => {
		viewing = record;
		open = true;
	};

	const named = (record: TrainingRecordRow) =>
		person === 'student' ? record.student.name : record.instructor;
	/** A gradesheet VATUSA doesn't hold yet; never a voided one, nor while VATUSA can't be read. */
	const notFiled = (record: TrainingRecordRow) =>
		record.lesson !== null && !record.lesson.voided && record.lesson.filed === false;
	const duration = (minutes: number | null) =>
		minutes === null ? null : formatDuration(minutes, 'short');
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
	{#if unreadable}
		<div class="px-4 py-4">
			<Alert level="caution">VATUSA's records can't be read right now.</Alert>
		</div>
	{/if}
	{#if rows.length === 0}
		{#if !unreadable}<EmptyState size="inline" class="px-4 py-6">{empty}</EmptyState>{/if}
	{:else}
		<div class={unreadable ? 'border-t border-border' : undefined}>
			<PagedList items={rows} perPage={PER_PAGE} label="Training record pages">
				{#snippet children(shown)}
					{#each shown as record (record.key)}
						<!-- The row never wraps: its button keeps the right edge, and the text beside it wraps. -->
						<li class="flex items-start justify-between gap-x-4 px-4 py-3">
							<div class="flex min-w-0 flex-1 flex-col gap-1">
								<!-- One run of text, not a row: a badge follows the last word of a title that wraps. -->
								<div>
									<span class="mr-2 whitespace-nowrap text-muted-foreground"
										>{@render day(record)}</span
									>
									{#if record.lesson}
										<span class="font-semibold">
											<span class="font-mono text-sm">{record.lesson.plan}</span>
											{record.lesson.title}
										</span>
										{#if record.lesson.voided}
											<span class="ml-1 inline-flex align-middle">
												<Badge size="sm" variant="gray">Voided</Badge>
											</span>
										{:else if record.lesson.result}
											<span class="ml-1 inline-flex align-middle">
												<Badge size="sm" variant={record.lesson.result.variant}>
													{record.lesson.result.label}
												</Badge>
											</span>
										{/if}
									{:else}
										<span class="font-mono">{record.position}</span>
									{/if}
									{#if record.exam}
										<span class="ml-1 inline-flex align-middle">{@render exam(record)}</span>
									{/if}
								</div>
								<Text size="small">
									{[
										named(record),
										duration(record.minutes),
										record.location,
										notFiled(record)
											? 'Not filed yet'
											: record.score === null
												? null
												: `Progress ${record.score} of 5`
									]
										.filter(Boolean)
										.join(' · ')}
								</Text>
							</div>
							<div class="shrink-0">
								{#if record.lesson}
									{#if record.lesson.linked}
										<Button size="sm" variant="secondary" href="/gradesheets/{record.lesson.id}">
											Gradesheet<span class="sr-only"
												>, {record.lesson.plan}, <Time value={record.day} show="date" /></span
											>
										</Button>
									{/if}
								{:else}
									<Button size="sm" variant="secondary" onclick={() => view(record)}>
										View<span class="sr-only"
											>, {record.position}, <Time value={record.day} show="date" /></span
										>
									</Button>
								{/if}
							</div>
						</li>
					{/each}
				{/snippet}
			</PagedList>
		</div>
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
