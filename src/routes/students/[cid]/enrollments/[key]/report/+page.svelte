<script lang="ts">
	import {
		Alert,
		Badge,
		Breadcrumbs,
		Icon,
		Link,
		PageHeader,
		Panel
	} from '@indy-center/centerline-svelte';
	import { mdiFormatListChecks } from '@mdi/js';
	import Report from '$lib/components/reports/Report.svelte';
	import { REPORT_UNREADABLE } from '$lib/course-report';
	import { CMS_UNREADABLE } from '$lib/gradesheets-switch';
	import { STANDING_BADGE } from '$lib/lesson-result';

	let { data } = $props();

	const person = $derived(data.person);
	const request = $derived(data.request);
	/** The request page's trail, its request crumb linked, then this page. */
	const crumbs = $derived.by(() => {
		const page = `/students/${person.cid}/enrollments/${request.key}`;
		const here = { href: page, label: `${request.course}, ${request.key}` };
		const report = { href: `${page}/report`, label: 'Report' };
		return data.viewer === 'staff'
			? [{ href: '/waitlist', label: 'Waitlist' }, here, report]
			: [
					data.viewer === 'admin'
						? { href: '/students', label: 'Students' }
						: { href: '/teach', label: 'Teach' },
					{ href: `/students/${person.cid}`, label: person.name },
					here,
					report
				];
	});
</script>

<svelte:head>
	<title>Report: {request.courseName}, {person.name} | Training | Indy Center</title>
</svelte:head>

<Breadcrumbs items={crumbs} class="mb-4" />
<PageHeader title="Report" class="mb-6" />

<div class="flex flex-col gap-6">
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
							<Badge size="sm" variant={STANDING_BADGE[plan.standing].variant}>
								{STANDING_BADGE[plan.standing].label}
							</Badge>
						</li>
					{/each}
				</ul>
			{/if}
		</Panel>
	{/if}

	{#if data.report}
		<!-- A training admin's: averages, reasons and times for this student. -->
		<Report report={data.report} student />
	{:else if data.reportUnreadable}
		<Alert level="caution">{REPORT_UNREADABLE}</Alert>
	{/if}
</div>
