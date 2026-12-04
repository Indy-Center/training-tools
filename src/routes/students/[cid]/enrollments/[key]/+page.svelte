<script lang="ts">
	import {
		Alert,
		Badge,
		Breadcrumbs,
		Button,
		DescriptionList,
		Icon,
		Link,
		PageHeader,
		Panel,
		Table,
		Th,
		Time,
		toast,
		type BadgeVariant
	} from '@indy-center/centerline-svelte';
	import AvailabilityDialog from '$lib/components/AvailabilityDialog.svelte';
	import { CARD_DATE_FIELDS } from '$lib/card-page';
	import { mdiFormatListChecks, mdiOpenInNew, mdiPencilOutline } from '@mdi/js';
	import StudentControls from '$lib/components/teachers/StudentControls.svelte';
	import TrainingRecords from '$lib/components/TrainingRecords.svelte';
	import Report from '$lib/components/reports/Report.svelte';
	import { REPORT_UNREADABLE } from '$lib/course-report';
	import { CMS_UNREADABLE } from '$lib/gradesheets-switch';
	import { REASON_LABELS } from '$lib/grading';
	import type { PlanStanding } from '$lib/passing';
	import { REQUEST_STATUS } from '../../../status';
	import EnrollmentDetails from './EnrollmentDetails.svelte';
	import RequestActions from './RequestActions.svelte';

	let { data, form } = $props();

	let editingAvailability = $state(false);

	const person = $derived(data.person);
	const request = $derived(data.request);
	const status = $derived(REQUEST_STATUS[request.status] ?? [request.status, 'gray' as const]);
	const admin = $derived(data.viewer === 'admin');
	/** `training:students:manage` without admin: `/students` and the controller's page are closed to them. */
	const staff = $derived(data.viewer === 'staff');
	const here = $derived({
		href: `/students/${person.cid}/enrollments/${request.key}`,
		label: `${request.course}, ${request.key}`
	});
	const crumbs = $derived(
		staff
			? [{ href: '/waitlist', label: 'Waitlist' }, here]
			: [
					admin ? { href: '/students', label: 'Students' } : { href: '/teach', label: 'Teach' },
					{ href: `/students/${person.cid}`, label: person.name },
					here
				]
	);

	/** A teacher's time as "3:05", hours and minutes, as drawn. */
	function hoursAndMinutes(seconds: number) {
		const minutes = Math.round(seconds / 60);
		return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}`;
	}

	/** A lesson plan's standing as its badge. A neutral repeat stands on a pass. */
	const STANDING: Record<PlanStanding, [string, BadgeVariant]> = {
		credited: ['Credit', 'gray'],
		passed: ['Passed', 'green'],
		neutral: ['Passed', 'green'],
		'not-passed': ['Not passed', 'orange'],
		'not-started': ['Not started', 'gray']
	};
</script>

<svelte:head>
	<title>{request.courseName}, {person.name} | Training | Indy Center</title>
</svelte:head>

<Breadcrumbs items={crumbs} class="mb-4" />
<PageHeader title={request.courseName} class="mb-6">
	<span class="flex flex-wrap items-center gap-x-2 gap-y-1">
		{#if staff}<span>{person.name}</span>{:else}<Link href="/students/{person.cid}"
				>{person.name}</Link
			>{/if}<span aria-hidden="true">·</span>
		{#if person.pronouns}<span>{person.pronouns}</span><span aria-hidden="true">·</span>{/if}
		<Badge size="sm">{request.course}</Badge>
		<Badge size="sm" pill variant={status[1]}>{status[0]}</Badge>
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
		<!-- The page's menu. Staff's: none on a closed request or at Audit, where the load sends no row. -->
		{#if data.row}
			<RequestActions
				row={data.row}
				removalReasons={data.removalReasons}
				place={data.place}
				placedCode={data.placed?.code ?? null}
				allow={data.allow}
				openLessons={data.openLessons}
				release={data.release}
			/>
		{:else if data.offer}
			<StudentControls
				student={{
					enrollmentId: request.id,
					cid: person.cid,
					name: person.name,
					course: request.course
				}}
				offer={data.offer}
				choices={data.choices}
				nextCode={data.nextCode}
			/>
		{/if}
	{/snippet}
</PageHeader>

{#if form?.sheetError}
	<Alert level="danger" class="mb-6">{form.sheetError}</Alert>
{/if}
{#if form?.sheetNote}
	<Alert level="info" class="mb-6">{form.sheetNote}</Alert>
{/if}
{#if form?.flowError}
	<Alert level="danger" class="mb-6">{form.flowError}</Alert>
{:else if form?.flowDone}
	<Alert level="success" class="mb-6">{form.flowDone}</Alert>
{/if}

{#if data.identityDown}
	<Alert level="caution" class="mb-6">Names can't be read right now, so initials are shown.</Alert>
{/if}

{#if data.hold.length}
	<Alert level="caution" class="mb-6">
		Certification on hold: the card is missing {data.hold.join(', ')}.
	</Alert>
{/if}

<div class="grid items-start gap-6 md:grid-cols-3">
	<div class="flex min-w-0 flex-col gap-6 md:col-span-2">
		{#if admin || staff}
			<Panel title="Enrollment details" level={2}>
				{#snippet icon()}<Icon path={mdiPencilOutline} />{/snippet}
				{#if data.jiraError}
					<Alert level="danger">{data.jiraError}</Alert>
				{:else if data.card && staff}
					<!-- Saving the card is a training admin's (`?/edit`): staff read it. -->
					<div class="flex flex-col gap-4">
						<p class="text-sm text-muted-foreground">Only a training admin can change these.</p>
						<DescriptionList>
							<div>
								<dt>Stage</dt>
								<dd>{data.card.status ?? '–'}</dd>
							</div>
							<div>
								<dt>RE Instructor</dt>
								<dd class="font-mono">{data.card.reInstructor ?? 'None'}</dd>
							</div>
							{#each CARD_DATE_FIELDS as { key, label } (key)}
								<div>
									<dt>{label}</dt>
									<dd>
										{#if data.card.dates[key]}<Time
												value={data.card.dates[key]}
												show="date"
											/>{:else}&ndash;{/if}
									</dd>
								</div>
							{/each}
						</DescriptionList>
					</div>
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
							row={data.row}
						/>
					{/key}
				{/if}
			</Panel>
		{/if}
		<TrainingRecords
			records={data.records}
			readable={data.vatusaReadable}
			lead={data.lead}
			empty="No training records on VATUSA for this request."
		/>
	</div>

	<!-- The side panels: Training, then what is outstanding and the lesson plans. -->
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
				{#if request.edition}
					<div>
						<dt>Course</dt>
						<dd>{request.edition}</dd>
					</div>
				{/if}
				{#if data.progress}
					<div>
						<dt>Passed</dt>
						<dd>{data.progress.passed} of {data.progress.of}</dd>
					</div>
				{/if}
				{#if data.next}
					<div>
						<dt>Next</dt>
						<dd>{data.next.code} {data.next.title}</dd>
					</div>
				{/if}
				{#if data.placed}
					<div>
						<dt>Placed</dt>
						<dd>
							{#if data.placed.code}At {data.placed.code},{' '}{/if}<Time
								value={data.placed.at}
								show="date"
							/>.{#if data.placed.reason}{' '}{data.placed.reason}{/if}
						</dd>
					</div>
				{/if}
				<!-- A training admin's: each teacher allowed to examine, as logged on the card. -->
				{#each data.allow?.allowed ?? [] as allowed (allowed.cid)}
					<div>
						<dt>Allowed examiner</dt>
						<dd>{allowed.name}, <Time value={allowed.at} show="date" /></dd>
					</div>
				{/each}
				<!-- A training admin's: each lesson a teacher has open, never its content. -->
				{#each data.openLessons as lesson (lesson.id)}
					<div>
						<dt>Open lesson</dt>
						<dd>{lesson.code ? `${lesson.code}, ` : ''}{lesson.teacher}</dd>
					</div>
				{/each}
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
			<!-- A training admin's and the assigned teacher's, not in the menu: one dialog, `AvailabilityDialog`. -->
			{#if data.mayEditAvailability}
				<div class="mt-4">
					<Button size="sm" variant="secondary" onclick={() => (editingAvailability = true)}>
						Edit availability and contact
					</Button>
				</div>
				<AvailabilityDialog
					bind:open={editingAvailability}
					title="Availability and contact"
					label="Availability"
					value={request.availability}
					contact={request.contactOption}
					action="?/editAvailabilityAndContact"
					fields={{ id: request.id }}
					onsaved={() => toast('success', `Saved ${person.name}’s availability and contact.`)}
				/>
			{/if}
		</Panel>

		{#if data.outstanding}
			<Panel title="Outstanding on {data.outstanding.code}" level={2}>
				<ul class="flex flex-col gap-2 text-sm">
					{#each data.outstanding.items as item (item.number)}
						<li>
							<span class="font-mono text-muted-foreground">{item.number}</span>
							{item.name}{#if item.reason}
								<span class="text-muted-foreground">· {REASON_LABELS[item.reason]}</span>{/if}
						</li>
					{/each}
				</ul>
			</Panel>
		{/if}

		{#if data.taught}
			<!-- A training admin's: the 40% rule's shares, never worked out here. -->
			<Panel title="Who taught them" level={2}>
				<div class="flex flex-col gap-3">
					<Table hideCaption>
						{#snippet caption()}Training for the rating{/snippet}
						<thead>
							<tr>
								<Th scope="col">Teacher</Th>
								<Th scope="col">Time</Th>
								<Th scope="col">Share</Th>
							</tr>
						</thead>
						<tbody>
							{#each data.taught.teachers as teacher (teacher.cid)}
								<tr>
									<Th scope="row">{teacher.name}</Th>
									<td>{hoursAndMinutes(teacher.seconds)}</td>
									<td>{teacher.share}</td>
								</tr>
							{/each}
						</tbody>
					</Table>
					{#if data.taught.from === 'saved' && data.taught.readAt}
						<p class="text-sm text-muted-foreground">
							VATUSA can't be read right now, so these are as read on <Time
								value={data.taught.readAt}
								show="date"
							/>.
						</p>
					{/if}
				</div>
			</Panel>
		{/if}

		{#if data.plans}
			<!-- Every lesson is filed to VATUSA, so the lessons are rows in Training records; this rolls them up by plan. -->
			<Panel title="Lesson plans" level={2} flush>
				{#snippet icon()}<Icon path={mdiFormatListChecks} />{/snippet}
				{#if data.plans.unreadable}
					<div class="px-4 py-4">
						<Alert level="caution">{CMS_UNREADABLE}</Alert>
					</div>
				{:else}
					<ul class="divide-y divide-border">
						{#each data.plans.rows as plan (plan.code)}
							<li class="flex items-start justify-between gap-3 px-4 py-3">
								<span class="flex min-w-0 flex-col">
									{#if plan.gradesheet}
										<!-- The plan's latest gradesheet; every one is in Training records. -->
										<Link href="/gradesheets/{plan.gradesheet}"
											><span class="font-mono text-sm font-semibold">{plan.code}</span>
											{plan.title}</Link
										>
									{:else}
										<span
											><span class="font-mono text-sm font-semibold">{plan.code}</span>
											{plan.title}</span
										>
									{/if}
									{#if plan.lessons}
										<span class="text-sm text-muted-foreground"
											>{plan.lessons} {plan.lessons === 1 ? 'lesson' : 'lessons'}</span
										>
									{/if}
								</span>
								<Badge size="sm" variant={STANDING[plan.standing][1]}>
									{STANDING[plan.standing][0]}
								</Badge>
							</li>
						{/each}
					</ul>
				{/if}
			</Panel>
		{/if}
	</div>
</div>

{#if data.report}
	<!-- A training admin's: averages, reasons and times for this student. -->
	<div class="mt-6 flex flex-col gap-6"><Report report={data.report} student /></div>
{:else if data.reportUnreadable}
	<Alert level="caution" class="mt-6">{REPORT_UNREADABLE}</Alert>
{/if}
