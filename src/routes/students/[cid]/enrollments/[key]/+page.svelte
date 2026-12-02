<script lang="ts">
	import {
		Alert,
		Badge,
		Breadcrumbs,
		DescriptionList,
		Icon,
		Link,
		PageHeader,
		Panel,
		Time,
		type BadgeVariant
	} from '@indy-center/centerline-svelte';
	import { mdiOpenInNew, mdiPencilOutline } from '@mdi/js';
	import TrainingRecords from '$lib/components/TrainingRecords.svelte';
	import { REQUEST_STATUS } from '../../../status';
	import EnrollmentDetails from './EnrollmentDetails.svelte';
	import RequestActions from './RequestActions.svelte';

	let { data, form } = $props();

	const person = $derived(data.person);
	const request = $derived(data.request);
	const status = $derived(REQUEST_STATUS[request.status] ?? [request.status, 'gray']);
	const crumbs = $derived([
		{ href: '/students', label: 'Students' },
		{ href: `/students/${person.cid}`, label: person.name },
		{
			href: `/students/${person.cid}/enrollments/${request.key}`,
			label: `${request.course}, ${request.key}`
		}
	]);
</script>

<svelte:head>
	<title>{request.courseName}, {person.name} | Training | Indy Center</title>
</svelte:head>

<div class="mx-auto w-full max-w-7xl px-4 pt-8 pb-16">
	<Breadcrumbs items={crumbs} class="mb-4" />
	<PageHeader title={request.courseName} class="mb-6">
		<span class="flex flex-wrap items-center gap-x-2 gap-y-1">
			<Link href="/students/{person.cid}">{person.name}</Link><span aria-hidden="true">·</span>
			<Badge size="sm">{request.course}</Badge>
			<Badge size="sm" pill variant={status[1] as BadgeVariant}>{status[0]}</Badge>
			{#if data.jiraUrl}
				<span aria-hidden="true">·</span>
				<Link
					href={data.jiraUrl}
					target="_blank"
					rel="noopener noreferrer"
					class="inline-flex items-center gap-1"
				>
					<span class="font-mono">{request.key}</span> on Jira (new tab)<Icon path={mdiOpenInNew} />
				</Link>
			{/if}
		</span>
		{#snippet actions()}
			<!-- None on a closed request or at Audit: the load sends no row for them. -->
			{#if data.row}
				<RequestActions row={data.row} removalReasons={data.removalReasons} />
			{/if}
		{/snippet}
	</PageHeader>

	{#if form?.sheetError}
		<Alert level="danger" class="mb-6">{form.sheetError}</Alert>
	{/if}
	{#if form?.sheetNote}
		<Alert level="info" class="mb-6">{form.sheetNote}</Alert>
	{/if}

	{#if data.hold.length}
		<Alert level="caution" class="mb-6">
			Certification on hold: the card is missing {data.hold.join(', ')}.
		</Alert>
	{/if}

	<div class="grid items-start gap-6 md:grid-cols-3">
		<div class="flex min-w-0 flex-col gap-6 md:col-span-2">
			<Panel title="Enrollment details" level={2}>
				{#snippet icon()}<Icon path={mdiPencilOutline} />{/snippet}
				{#if data.jiraError}
					<Alert level="danger">{data.jiraError}</Alert>
				{:else if data.card}
					<!-- Started again from the card each time it is read back. -->
					{#key data.card}
						<EnrollmentDetails
							issueKey={request.key}
							course={request.course}
							card={data.card}
							stages={data.stages}
							examiners={data.examiners}
							removalReasons={data.removalReasons}
							error={form?.editError}
						/>
					{/key}
				{/if}
			</Panel>
			<TrainingRecords
				records={data.records}
				lead={data.lead}
				empty="No training records on VATUSA for this request."
			/>
		</div>

		<div class="flex min-w-0 flex-col gap-6">
			<Panel title="Training" level={2}>
				<DescriptionList>
					<div>
						<dt>Teacher</dt>
						<dd>{request.teacher ?? '–'}</dd>
					</div>
					{#if request.status === 'rating-exam' || request.examiner}
						<div>
							<dt>Examiner</dt>
							<dd>{request.examiner ?? 'No examiner yet'}</dd>
						</div>
					{/if}
					{#if data.card}
						<div>
							<dt>RE attempts</dt>
							<dd>{data.card.reAttempts ?? 'None'}</dd>
						</div>
					{/if}
					<div>
						<dt>Requested</dt>
						<dd><Time value={request.requestedAt} show="date" /></dd>
					</div>
					<div>
						<dt>{request.closed ? status[0] : 'Status since'}</dt>
						<dd>
							{#if request.since}<Time value={request.since} show="date" />{:else}&ndash;{/if}
						</dd>
					</div>
					{#if !request.closed}
						<div>
							<dt>Availability</dt>
							<dd class="whitespace-pre-line">{request.availability ?? '–'}</dd>
						</div>
						<div>
							<dt>Contact</dt>
							<dd>{request.contact}</dd>
						</div>
					{/if}
				</DescriptionList>
			</Panel>
		</div>
	</div>
</div>
