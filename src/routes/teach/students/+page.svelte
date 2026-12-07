<script lang="ts">
	import {
		Alert,
		Badge,
		Breadcrumbs,
		EmptyState,
		Member,
		PageHeader,
		Panel,
		SearchInput
	} from '@indy-center/centerline-svelte';
	import StudentControls from '$lib/components/teachers/StudentControls.svelte';
	import { studentLink } from '$lib/card-page';
	import { STATUS_COLORS, STATUS_LABELS } from '$lib/enrollment-status';
	import { CMS_UNREADABLE } from '$lib/gradesheets-switch';
	import { searchStudents } from '$lib/student-search';

	let { data, form } = $props();

	let query = $state('');
	const shown = $derived(searchStudents(data.students, query));

	/** In training green, the rating exam yellow, as on `/teach`. */
	function statusVariant(status: string) {
		if (status === 'in-training') return 'green';
		if (status === 'rating-exam') return 'yellow';
		return STATUS_COLORS[status] ?? 'gray';
	}
</script>

<svelte:head>
	<title>Teach another student | Training | Indy Center</title>
</svelte:head>

<div class="mx-auto max-w-3xl">
	<Breadcrumbs
		items={[
			{ href: '/teach', label: 'Teach' },
			{ href: '/teach/students', label: 'Another student' }
		]}
		class="mb-4"
	/>
	<PageHeader title="Teach another student" class="mb-6">
		Students in training or waiting for a rating exam, on the courses you may teach. Their own
		teacher is told when you file.
	</PageHeader>

	{#if form?.flowError}
		<Alert level="danger" class="mb-6">{form.flowError}</Alert>
	{:else if form?.flowDone}
		<Alert level="success" class="mb-6">{form.flowDone}</Alert>
	{/if}

	<SearchInput label="Search students" placeholder="Name or CID" bind:value={query} class="mb-4" />
	<p role="status" class="sr-only">{shown.length} shown</p>

	<Panel title="Students" level={2} flush>
		{#if shown.length === 0}
			<div class="p-4">
				<EmptyState size="inline">
					{data.students.length === 0
						? 'Nobody you may teach is in training or waiting for a rating exam.'
						: 'No student matches.'}
				</EmptyState>
			</div>
		{:else}
			<ul class="divide-y divide-border">
				{#each shown as student (student.enrollmentId)}
					<li class="flex flex-wrap items-center justify-between gap-3 px-4 py-4">
						<div class="min-w-0">
							<div class="flex flex-wrap items-center gap-2">
								<Member
									name={student.name}
									cid={student.cid}
									href={studentLink(student.cid, student.key)}
								/>
								<Badge size="sm">{student.course}</Badge>
								<Badge size="sm" pill variant={statusVariant(student.status)}>
									{STATUS_LABELS[student.status] ?? student.status}
								</Badge>
							</div>
							<p class="mt-1 text-sm text-muted-foreground">
								{#if student.taughtBy}Taught by {student.taughtBy}.{/if}
								{#if student.status === 'rating-exam'}
									Waiting for a rating exam.
								{:else if student.next}
									Next: {student.next.code} {student.next.title}
								{:else if student.unreadable}
									{CMS_UNREADABLE}
								{/if}
							</p>
						</div>
						<StudentControls {student} offer={student.offer} variant="secondary" />
					</li>
				{/each}
			</ul>
		{/if}
	</Panel>
</div>
