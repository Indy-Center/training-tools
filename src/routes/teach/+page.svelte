<script lang="ts">
	import { enhance } from '$app/forms';
	import { page } from '$app/state';
	import type { SubmitFunction } from '@sveltejs/kit';
	import {
		Alert,
		Badge,
		Button,
		DescriptionList,
		EmptyState,
		Field,
		Input,
		Link,
		Member,
		Modal,
		PageHeader,
		Panel,
		Textarea,
		Time
	} from '@indy-center/centerline-svelte';
	import Timeline from '$lib/components/Timeline.svelte';
	import TrainingRecords from '$lib/components/TrainingRecords.svelte';
	import { AVAILABILITY_MAX_LENGTH } from '$lib/enrollment';
	import StudentControls from '$lib/components/teachers/StudentControls.svelte';
	import TeacherResourceIcon from '$lib/components/teachers/TeacherResourceIcon.svelte';
	import { studentLink } from '$lib/card-page';
	import { vatusaEvaluationUrl } from '$lib/config';
	import { notificationLabel, STATUS_COLORS, STATUS_LABELS } from '$lib/enrollment-status';
	import { RESULT_WORDS } from '$lib/lesson-result';
	import { CMS_UNREADABLE } from '$lib/gradesheets-switch';
	import {
		MAX_STUDENT_SLOTS,
		QUALIFICATION_LEVEL_LABELS,
		STUDENT_MESSAGE_MAX_LENGTH,
		TEACHER_STATUS_LABELS
	} from '$lib/teachers';

	let { data, form } = $props();

	/** Edit availability and slots: open, and being saved. */
	let editing = $state(false);
	let saving = $state(false);

	const savingProfile: SubmitFunction = () => {
		saving = true;
		return async ({ result, update }) => {
			// Keep what was typed when the save is refused; close when it is saved.
			await update({ reset: false });
			saving = false;
			if (result.type === 'success') editing = false;
		};
	};

	const profileError = (field: 'studentSlots' | 'availability' | 'studentMessage') =>
		(form as { profileErrors?: Partial<Record<string, string>> } | null)?.profileErrors?.[field];

	/** Set by the report form when it sends someone back here: `stuck` when the card didn't move. */
	const card = $derived(page.url.searchParams.get('card'));
	/** The student an examiner has just reported on: their VATUSA evaluation form comes next. */
	const evaluate = $derived.by(() => {
		const cid = page.url.searchParams.get('evaluate');
		return cid && /^\d+$/.test(cid) ? cid : null;
	});

	/** In training green, the rating exam yellow; the rest as everywhere. */
	function statusVariant(status: string) {
		if (status === 'in-training') return 'green';
		if (status === 'rating-exam') return 'yellow';
		return STATUS_COLORS[status] ?? 'gray';
	}
</script>

<svelte:head>
	<title>Teach | Training | Indy Center</title>
</svelte:head>

<PageHeader title="Teach" class="mb-6">
	{#snippet actions()}
		<Button variant="secondary" href="/teach/students">Teach another student</Button>
	{/snippet}
</PageHeader>

{#if data.teacher.status === 'loa'}
	<Alert level="caution" class="mb-6">
		You are on LOA, so you are not offered new students. Your slots stay visible here so you can
		show you are ready when you come back; they are not counted as open anywhere else.
	</Alert>
{/if}

{#if data.selfAssigned}
	<Alert level="info" class="mb-6">
		Your own enrollment is assigned to you. You cannot teach yourself — ask training staff to assign
		another teacher.
	</Alert>
{/if}

<!-- After Finish files a lesson: what was filed, with its gradesheet. -->
{#if !form && data.filed}
	<Alert level="success" class="mb-6">
		{data.filed.plan} is filed for {data.filed.student}: {RESULT_WORDS[data.filed.result]}.
		{#if data.filed.next}Next: {data.filed.next}.{/if}
		<Link href="/gradesheets/{data.filed.id}">Gradesheet</Link>
	</Alert>
	{#if data.filed.cardWaiting}
		<Alert level="caution" class="mb-6">The card hasn't moved yet. The app will keep trying.</Alert>
	{/if}
{/if}

<!-- After a training report: filed is the report's toast; these stay until read. -->
{#if !form}
	{#if card === 'stuck'}
		<Alert level="caution" class="mb-6">
			The report is filed, but the student's enrollment was not updated. Report this to the training
			admin; do not file the report again.
		</Alert>
	{/if}
	{#if evaluate}
		<Alert level="info" class="mb-6">
			Next, fill in the evaluation on VATUSA, and submit the promotion there if they passed.
			<Button
				href={vatusaEvaluationUrl(evaluate)}
				target="_blank"
				rel="noopener noreferrer"
				size="sm"
				variant="secondary"
				class="mt-2"
			>
				VATUSA evaluation form
			</Button>
		</Alert>
	{/if}
{/if}

{#if form?.flowError}
	<Alert level="danger" class="mb-6">{form.flowError}</Alert>
{:else if form?.flowDone}
	<Alert level="success" class="mb-6">{form.flowDone}</Alert>
{/if}

<div class="grid items-start gap-6 lg:grid-cols-3">
	<div class="flex min-w-0 flex-col gap-6 lg:col-span-2">
		{#if data.covers.length > 0}
			<Panel title="Lessons you have open for other teachers" level={2} flush>
				<ul class="divide-y divide-border">
					{#each data.covers as cover (cover.draftId)}
						<li class="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
							<div>
								<Member
									name={cover.name}
									cid={cover.cid}
									href={studentLink(cover.cid, cover.key)}
								/>
								<p class="text-sm text-muted-foreground">
									{#if cover.plan}{cover.plan}.{/if}
									{#if cover.taughtBy}{cover.taughtBy}’s student.{/if}
								</p>
							</div>
							<Button href="/teach/lesson/{cover.draftId}">
								Resume{cover.plan ? ` ${cover.plan}` : ''}
							</Button>
						</li>
					{/each}
				</ul>
			</Panel>
		{/if}

		<Panel title="Your students" level={2} flush>
			{#if data.students.length === 0}
				<div class="p-4">
					<EmptyState size="inline">Nobody is in training with you right now.</EmptyState>
				</div>
			{:else}
				<ul class="divide-y divide-border">
					{#each data.students as student (student.enrollmentId)}
						<li class="px-4 py-4">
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
							<!--
								When and how to reach them on the left and their lessons on the right,
								as the same short lines; one under the other on a phone.
							-->
							<div class="mt-3 grid gap-x-8 gap-y-2 text-sm sm:grid-cols-2">
								<dl class="grid min-w-0 grid-cols-[4.5rem_1fr] content-start gap-x-3 gap-y-1">
									<dt class="text-muted-foreground">Available</dt>
									<dd class="whitespace-pre-line">{student.availability ?? 'Not given'}</dd>
									{#if student.notificationPreference}
										<dt class="text-muted-foreground">Contact</dt>
										<dd>
											{#if student.contactDiscordId}
												<Link
													href="https://discord.com/users/{student.contactDiscordId}"
													target="_blank"
													rel="noopener noreferrer"
													>{notificationLabel(student.notificationPreference)}<span class="sr-only">
														(opens in a new tab)</span
													></Link
												>
											{:else}
												{notificationLabel(student.notificationPreference)}
											{/if}
											{#if student.contactEmail}
												·
												<Link href="mailto:{student.contactEmail}">{student.contactEmail}</Link>
											{/if}
										</dd>
									{/if}
								</dl>
								{#if student.gradesheets}
									<dl class="grid min-w-0 grid-cols-[4.5rem_1fr] content-start gap-x-3 gap-y-1">
										{#if student.last}
											<dt class="text-muted-foreground">Last</dt>
											<dd>
												{student.last.code}
												<Time value={student.last.on} show="date" />, {RESULT_WORDS[
													student.last.result
												]}.
											</dd>
										{/if}
										{#if student.offer.resume}
											<!-- A lesson they set up and haven't filed: Resume goes back to it. -->
											<dt class="text-muted-foreground">Started</dt>
											<dd>{student.offer.resume.code ?? 'A lesson'}, not filed yet</dd>
										{:else if student.status === 'rating-exam'}
											<dt class="text-muted-foreground">Next</dt>
											<dd>Rating exam. Lessons may still be taught as practice.</dd>
										{:else if student.next}
											<dt class="text-muted-foreground">Next</dt>
											<dd>
												{student.next.code}
												{student.next.title}
												{#if student.next.repeat}<Badge size="sm" variant="orange">Repeat</Badge
													>{/if}
											</dd>
										{:else if student.unreadable}
											<dt class="text-muted-foreground">Next</dt>
											<dd>{CMS_UNREADABLE}</dd>
										{/if}
									</dl>
								{/if}
							</div>
							<div class="mt-5">
								<StudentControls
									{student}
									offer={student.offer}
									choices={student.choices}
									nextCode={student.next?.code ?? null}
									preview={student.offer.resume
										? null
										: student.status === 'rating-exam'
											? student.examUrl
												? { label: 'Preview rating exam', href: student.examUrl }
												: null
											: student.next
												? { label: 'Preview next lesson', href: student.next.libraryUrl }
												: null}
									links={student.last
										? [{ label: 'View last gradesheet', href: `/gradesheets/${student.last.id}` }]
										: []}
								/>
							</div>
						</li>
					{/each}
				</ul>
			{/if}
		</Panel>

		{#if data.evaluates || data.exams.length > 0}
			<Panel title="Rating exams" level={2} flush>
				{#if data.exams.length === 0}
					<div class="p-4">
						<EmptyState size="inline">Nobody is waiting on a rating exam.</EmptyState>
					</div>
				{:else}
					<ul class="divide-y divide-border">
						{#each data.exams as exam (exam.enrollmentId)}
							<li class="px-4 py-4">
								<div class="flex flex-wrap items-center gap-2">
									<Member name={exam.name} cid={exam.cid} href={studentLink(exam.cid, exam.key)} />
									<Badge size="sm">{exam.course}</Badge>
								</div>
								<p class="mt-1 text-sm text-muted-foreground">
									Taught by {exam.taughtBy ?? '—'}.
									{#if exam.offer.result}
										You are the examiner.
									{:else if exam.examiner}
										Examiner {exam.examiner}.
									{:else}
										No examiner yet.
									{/if}
								</p>
								{#if exam.availability}
									<p class="mt-1 text-sm whitespace-pre-line text-muted-foreground">
										{exam.availability}
									</p>
								{/if}
								<div class="mt-3">
									<StudentControls student={exam} offer={exam.offer} />
								</div>
							</li>
						{/each}
					</ul>
				{/if}
			</Panel>
		{/if}

		<!-- What `/teachers/[cid]` shows them of their own: the records they filed, and their Log. -->
		<TrainingRecords
			records={data.records}
			readable={data.vatusaReadable}
			person="student"
			empty="No training records filed on VATUSA."
		/>
		<Timeline entries={data.timeline} names={data.names} />
	</div>

	<div class="flex min-w-0 flex-col gap-6">
		<Panel title="Availability and slots" level={2}>
			<DescriptionList>
				<div>
					<dt>Status</dt>
					<dd>
						<Badge size="sm" pill variant={data.teacher.status === 'loa' ? 'orange' : 'green'}>
							{TEACHER_STATUS_LABELS[data.teacher.status]}
						</Badge>
					</dd>
				</div>
				<div>
					<dt>Students in training</dt>
					<dd>
						{data.slots.used}{#if data.slots.total !== null}{' '}of {data.slots.total}{/if}
					</dd>
				</div>
				<div>
					<dt>Open slots</dt>
					<dd>{data.slots.available ?? 'Set your slots'}</dd>
				</div>
				<div>
					<dt>Availability</dt>
					<dd class="whitespace-pre-line">{data.teacher.availability ?? 'Not set'}</dd>
				</div>
				<div>
					<dt>Message to students</dt>
					<dd class="whitespace-pre-line">{data.teacher.studentMessage ?? 'Not set'}</dd>
				</div>
			</DescriptionList>
			<div class="mt-4">
				<Button variant="secondary" onclick={() => (editing = true)}>Edit</Button>
			</div>

			<!-- Their own details, saved here: the same form and save as `/teachers/[cid]`. -->
			<Modal bind:open={editing} title="Edit availability and slots">
				<form
					id="own-profile"
					method="POST"
					action="?/updateProfile"
					novalidate
					use:enhance={savingProfile}
					class="flex flex-col gap-4"
				>
					{#if form?.profileError}
						<Alert level="danger">{form.profileError}</Alert>
					{/if}
					<Field id="studentSlots" label="Student slots" error={profileError('studentSlots')}>
						{#snippet children(control)}
							<Input
								{...control}
								name="studentSlots"
								type="number"
								min="0"
								max={MAX_STUDENT_SLOTS}
								step="1"
								value={data.teacher.studentSlots ?? ''}
								placeholder="Not set"
								class="max-w-32"
							/>
						{/snippet}
					</Field>
					<Field id="availability" label="Availability" error={profileError('availability')}>
						{#snippet children(control)}
							<Textarea
								{...control}
								name="availability"
								rows={4}
								maxlength={AVAILABILITY_MAX_LENGTH}
								placeholder="e.g. Weeknights after 7pm Eastern, most Sundays"
								value={data.teacher.availability ?? ''}
							/>
						{/snippet}
					</Field>
					<Field
						id="studentMessage"
						label="Message to students"
						hint="Sent to each new student in Discord when you are paired: a booking link, how you like to work, anything they should know."
						error={profileError('studentMessage')}
					>
						{#snippet children(control)}
							<Textarea
								{...control}
								name="studentMessage"
								rows={3}
								maxlength={STUDENT_MESSAGE_MAX_LENGTH}
								placeholder="e.g. Book a session with me at https://…"
								value={data.teacher.studentMessage ?? ''}
							/>
						{/snippet}
					</Field>
				</form>
				{#snippet actions()}
					<Button variant="secondary" onclick={() => (editing = false)}>Cancel</Button>
					<Button type="submit" form="own-profile" busy={saving} busyLabel="Saving">Save</Button>
				{/snippet}
			</Modal>
		</Panel>

		<Panel title="Your qualifications" level={2}>
			<DescriptionList>
				{#each data.qualifications as qualification (qualification.code)}
					<div>
						<dt>{qualification.code}</dt>
						<dd class={qualification.level ? undefined : 'text-muted-foreground'}>
							{QUALIFICATION_LEVEL_LABELS[qualification.level ?? 'none']}
						</dd>
					</div>
				{/each}
			</DescriptionList>
		</Panel>

		<!-- Kept by the Training Admin in the CMS; not shown when there are none or the CMS is down. -->
		<!-- Streamed: drawn when the read finishes, so the rest of the page never waits on the CMS. -->
		{#await data.resources then resources}
			{#if resources.length > 0}
				<Panel title="Teacher resources" level={2} flush>
					<ul class="divide-y divide-border">
						{#each resources as resource, index (index)}
							<li class="flex gap-3 px-4 py-3">
								<TeacherResourceIcon
									name={resource.icon}
									class="mt-0.5 h-5 w-5 shrink-0 text-muted-foreground"
								/>
								<div class="min-w-0">
									<Link
										href={resource.url}
										target={resource.newTab ? '_blank' : undefined}
										rel={resource.newTab ? 'noopener noreferrer' : undefined}
									>
										{resource.title}
									</Link>
									<!-- Admin-supplied plain text: always as text, never {@html} (decisions/0036). -->
									{#if resource.description}
										<!-- One line: pre-line keeps the CMS's line breaks, and would draw any Prettier adds. -->
										<!-- prettier-ignore -->
										<p class="mt-0.5 text-sm whitespace-pre-line text-muted-foreground">{resource.description}</p>
									{/if}
								</div>
							</li>
						{/each}
					</ul>
				</Panel>
			{/if}
		{/await}
	</div>
</div>
