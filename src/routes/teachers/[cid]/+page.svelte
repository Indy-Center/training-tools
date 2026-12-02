<script lang="ts">
	import { tick } from 'svelte';
	import { enhance } from '$app/forms';
	import type { SubmitFunction } from '@sveltejs/kit';
	import {
		Alert,
		Badge,
		Breadcrumbs,
		Button,
		Chip,
		DescriptionList,
		EmptyState,
		Field,
		Fieldset,
		Icon,
		Input,
		Link,
		Member,
		Panel,
		Radio,
		Select,
		Text,
		Textarea,
		Time,
		type BadgeVariant
	} from '@indy-center/centerline-svelte';
	import {
		mdiAccountMultipleCheck,
		mdiCalendarClock,
		mdiCog,
		mdiOpenInNew,
		mdiSeal
	} from '@mdi/js';
	import PersonHeader from '$lib/components/PersonHeader.svelte';
	import Timeline from '$lib/components/Timeline.svelte';
	import TrainingRecords from '$lib/components/TrainingRecords.svelte';
	import {
		CREDENTIAL_KIND_HEADINGS,
		MAX_STUDENT_SLOTS,
		QUALIFICATION_LEVEL_LABELS,
		STUDENT_MESSAGE_MAX_LENGTH,
		type QualificationLevel
	} from '$lib/teachers';
	import { levelBadge, roleWords } from '$lib/teacher-roster';
	import { AVAILABILITY_MAX_LENGTH } from '$lib/enrollment';
	import { REQUEST_STATUS } from '../../students/status';

	let { data, form } = $props();

	const teacher = $derived(data.teacher);

	/**
	 * Which of the page's forms is being saved, if any. Each panel is its own
	 * form and saves only its own fields; the others' buttons wait until it is
	 * done, so two saves cannot cross.
	 */
	let saving = $state<'profile' | 'qualifications' | 'admin' | null>(null);

	function submitting(which: NonNullable<typeof saving>): SubmitFunction {
		return () => {
			saving = which;
			return async ({ update }) => {
				// Keep what was typed on the form after saving; it is the saved value.
				await update({ reset: false });
				saving = null;
			};
		};
	}

	const canEditProfile = $derived(teacher.onRoster && (data.manager || data.self));
	const canAdmin = $derived(teacher.onRoster && data.manager);

	const crumbs = $derived([
		data.manager ? { href: '/teachers', label: 'Teachers' } : { href: '/teach', label: 'Teach' },
		{ href: `/teachers/${teacher.cid}`, label: teacher.name }
	]);

	// The choice is the page's own until it is saved; a save reloads it.
	let status = $derived<string>(teacher.status);

	// The first field the save refused takes focus, so its message is read.
	const PROFILE_FIELDS = ['studentSlots', 'availability', 'studentMessage'] as const;
	$effect(() => {
		const errors = form?.profileErrors as Partial<Record<string, string>> | undefined;
		const first = errors && PROFILE_FIELDS.find((field) => errors[field]);
		if (first) tick().then(() => document.getElementById(first)?.focus());
	});

	const profileError = (field: (typeof PROFILE_FIELDS)[number]) =>
		(form?.profileErrors as Partial<Record<string, string>> | undefined)?.[field];
</script>

<svelte:head>
	<title>{teacher.name} | Training | Indy Center</title>
</svelte:head>

{#snippet level(value: QualificationLevel | null)}
	{#if value}
		<Badge size="sm" variant={levelBadge(value).variant as BadgeVariant}>
			{QUALIFICATION_LEVEL_LABELS[value]}
		</Badge>
	{:else}
		<span class="text-muted-foreground">{QUALIFICATION_LEVEL_LABELS.none}</span>
	{/if}
{/snippet}

<div class="mx-auto w-full max-w-7xl px-4 pt-8 pb-16">
	<Breadcrumbs items={crumbs} class="mb-4" />
	<PersonHeader
		name={teacher.name}
		cid={teacher.cid}
		rating={teacher.rating}
		about={roleWords(teacher.roles) || 'No teaching role'}
		class="mb-6"
	>
		{#snippet more()}
			{#if teacher.initials}
				<Chip>{teacher.initials}<span class="sr-only">, operating initials</span></Chip>
			{:else if teacher.initialsUnread}
				<span>Initials couldn’t be read</span>
			{:else}
				<span>No initials</span>
			{/if}
		{/snippet}
		{#snippet children()}
			<span class="flex flex-wrap items-center gap-2">
				{#if teacher.onRoster}
					<Badge size="sm" pill variant={teacher.status === 'loa' ? 'orange' : 'green'}>
						{teacher.status === 'loa' ? 'LOA' : 'Active'}
					</Badge>
				{:else}
					<Badge size="sm" pill variant="gray">Not on the teacher roster</Badge>
					{#if teacher.removedAt}
						<Text size="small" as="span" class="text-muted-foreground">
							Left <Time value={teacher.removedAt} show="date" />
						</Text>
					{/if}
				{/if}
			</span>
		{/snippet}
		{#snippet actions()}
			<!-- The same person's student page; it has a "Teacher page" button back. -->
			{#if data.manager}
				<Button variant="secondary" href="/students/{teacher.cid}">Student page</Button>
			{/if}
		{/snippet}
	</PersonHeader>

	<!-- Why their initials can't be shown, or why they count as having none. -->
	{#if teacher.initialsUnread}
		<Alert level="caution" class="mb-6">
			Initials couldn’t be read from identity just now, so this page can’t say whether {data.self
				? 'you have'
				: 'they have'} a pair. Reload the page in a moment.
		</Alert>
	{:else if teacher.initialsNotice}
		{@const notice = teacher.initialsNotice}
		<Alert level="caution" class="mb-6">
			{notice.lead}<Link href={notice.href} target="_blank" rel="noopener noreferrer"
				>{notice.linkText}<Icon path={mdiOpenInNew} class="ml-0.5 inline" /><span class="sr-only">
					(new tab)</span
				></Link
			>.
		</Alert>
	{/if}

	<!-- Phones: Students, Availability, Qualifications, Status, Timeline. From lg: two columns. -->
	<div class="flex flex-col gap-6 lg:grid lg:grid-cols-3 lg:items-start">
		<div class="contents lg:col-span-2 lg:flex lg:min-w-0 lg:flex-col lg:gap-6">
			<Panel title="Students" level={2} flush class="order-1 lg:order-none">
				{#snippet icon()}<Icon path={mdiAccountMultipleCheck} />{/snippet}
				{#if data.students.length === 0}
					<EmptyState size="inline" class="px-4 py-6">Nobody is assigned right now.</EmptyState>
				{:else}
					<ul class="divide-y divide-border">
						{#each data.students as student (student.enrollmentId)}
							<li class="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-4 py-3">
								<Member name={student.name} cid={student.cid} href="/students/{student.cid}" />
								<span class="flex flex-wrap items-center gap-2">
									<Badge size="sm">{student.course}</Badge>
									{#if student.key}
										<Link href="/students/{student.cid}/enrollments/{student.key}"
											>{student.courseName}<span class="sr-only">, {student.name}’s request</span
											></Link
										>
									{:else}
										<span>{student.courseName}</span>
									{/if}
									<Badge
										size="sm"
										pill
										variant={(REQUEST_STATUS[student.status]?.[1] ?? 'gray') as BadgeVariant}
									>
										{REQUEST_STATUS[student.status]?.[0] ?? student.status}
									</Badge>
								</span>
							</li>
						{/each}
					</ul>
				{/if}
			</Panel>

			<Panel title="Availability and slots" level={2} class="order-2 lg:order-none">
				{#snippet icon()}<Icon path={mdiCalendarClock} />{/snippet}
				{#if canEditProfile}
					<form
						method="POST"
						action="?/updateProfile"
						novalidate
						use:enhance={submitting('profile')}
						class="flex flex-col gap-4"
					>
						{#if form?.profileError}
							<Alert level="danger">{form.profileError}</Alert>
						{/if}
						<Field
							id="studentSlots"
							label="Students you can take at once"
							error={profileError('studentSlots')}
						>
							{#snippet children(control)}
								<Input
									{...control}
									name="studentSlots"
									type="number"
									min="0"
									max={MAX_STUDENT_SLOTS}
									step="1"
									value={teacher.studentSlots ?? ''}
									placeholder="Not set"
									class="max-w-32"
								/>
							{/snippet}
						</Field>
						<Field
							id="availability"
							label="When you can teach"
							error={profileError('availability')}
						>
							{#snippet children(control)}
								<Textarea
									{...control}
									name="availability"
									rows={4}
									maxlength={AVAILABILITY_MAX_LENGTH}
									placeholder="e.g. Weeknights after 7pm Eastern, most Sundays"
									value={teacher.availability ?? ''}
								/>
							{/snippet}
						</Field>
						<Field
							id="studentMessage"
							label="Message to your students"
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
									value={teacher.studentMessage ?? ''}
								/>
							{/snippet}
						</Field>
						<div>
							<Button
								type="submit"
								busy={saving === 'profile'}
								busyLabel="Saving"
								disabled={saving !== null && saving !== 'profile'}
							>
								Save
							</Button>
						</div>
					</form>
				{:else}
					<DescriptionList>
						<div>
							<dt>Students at once</dt>
							<dd>{teacher.studentSlots ?? 'Not set'}</dd>
						</div>
						<div>
							<dt>When they can teach</dt>
							<dd class="whitespace-pre-line">{teacher.availability ?? 'No availability set.'}</dd>
						</div>
						{#if teacher.studentMessage}
							<div>
								<dt>Message to students</dt>
								<dd class="whitespace-pre-line">{teacher.studentMessage}</dd>
							</div>
						{/if}
					</DescriptionList>
				{/if}
			</Panel>

			<!-- The student page's panel, naming each record's student. -->
			<TrainingRecords
				records={data.records}
				person="student"
				empty="No training records filed on VATUSA."
				class="order-5 lg:order-none"
			/>

			<!-- The student page's Timeline, the same log. Comments are about the person, so they never see them here either. -->
			<Timeline
				entries={data.timeline}
				names={data.names}
				commentAction={data.comments ? '?/comment' : undefined}
				commentError={form?.commentError}
				class="order-6 lg:order-none"
			/>
		</div>

		<div class="contents lg:flex lg:min-w-0 lg:flex-col lg:gap-6">
			<Panel title="Qualifications" level={2} class="order-3 lg:order-none">
				{#snippet icon()}<Icon path={mdiSeal} />{/snippet}
				{#if canAdmin}
					<form
						method="POST"
						action="?/setQualifications"
						use:enhance={submitting('qualifications')}
						class="flex flex-col gap-5"
					>
						{#if form?.qualificationErrors}
							<Alert level="danger">
								<ul>
									{#each form.qualificationErrors as problem (problem)}
										<li>{problem}</li>
									{/each}
								</ul>
							</Alert>
						{/if}
						{#each CREDENTIAL_KIND_HEADINGS as group (group.kind)}
							{@const rows = data.qualifications.filter((row) => row.kind === group.kind)}
							{#if rows.length > 0}
								<fieldset class="flex flex-col gap-4">
									<legend class="mb-3 text-sm font-semibold">{group.title}</legend>
									{#each rows as qualification (qualification.code)}
										{#if qualification.automatic}
											<div>
												<p class="text-sm font-medium">
													{qualification.name} ({qualification.code})
												</p>
												<p class="mt-1 flex flex-wrap items-center gap-2">
													{@render level(qualification.automatic)}<Text
														size="small"
														as="span"
														class="text-muted-foreground">Automatic for instructors</Text
													>
												</p>
											</div>
										{:else}
											<Field label="{qualification.name} ({qualification.code})">
												{#snippet children(control)}
													<Select
														{...control}
														name="level:{qualification.code}"
														value={qualification.level ?? ''}
													>
														<option value="">{QUALIFICATION_LEVEL_LABELS.none}</option>
														{#each qualification.allowed as allowed (allowed)}
															<option value={allowed}>{QUALIFICATION_LEVEL_LABELS[allowed]}</option>
														{/each}
													</Select>
												{/snippet}
											</Field>
										{/if}
									{/each}
								</fieldset>
							{/if}
						{/each}
						<div>
							<Button
								type="submit"
								busy={saving === 'qualifications'}
								busyLabel="Saving"
								disabled={saving !== null && saving !== 'qualifications'}
							>
								Save qualifications
							</Button>
						</div>
					</form>
				{:else}
					{#each CREDENTIAL_KIND_HEADINGS as group (group.kind)}
						{@const rows = data.qualifications.filter((row) => row.kind === group.kind)}
						{#if rows.length > 0}
							<h3 class="mb-2 text-sm font-semibold [&:not(:first-child)]:mt-5">{group.title}</h3>
							<DescriptionList>
								{#each rows as qualification (qualification.code)}
									<div>
										<dt>{qualification.name} ({qualification.code})</dt>
										<dd>
											{@render level(
												qualification.automatic ?? qualification.level
											)}{#if qualification.automatic}<Text
													size="small"
													as="span"
													class="ml-2 text-muted-foreground">Automatic</Text
												>{/if}
										</dd>
									</div>
								{/each}
							</DescriptionList>
						{/if}
					{/each}
				{/if}
			</Panel>

			{#if data.manager}
				<!-- Initials are identity's, shown in the header, and set on the teacher's profile. -->
				<Panel title="Status" level={2} class="order-4 lg:order-none">
					{#snippet icon()}<Icon path={mdiCog} />{/snippet}
					<form
						method="POST"
						action="?/updateAdmin"
						use:enhance={submitting('admin')}
						class="flex flex-col gap-4"
					>
						{#if form?.adminError}
							<Alert level="danger">{form.adminError}</Alert>
						{/if}
						<Fieldset legend="Teacher status" inline disabled={!canAdmin}>
							<Radio label="Active" name="status" value="active" bind:group={status} />
							<Radio label="LOA" name="status" value="loa" bind:group={status} />
						</Fieldset>
						{#if canAdmin}
							<div>
								<Button
									type="submit"
									busy={saving === 'admin'}
									busyLabel="Saving"
									disabled={saving !== null && saving !== 'admin'}
								>
									Save
								</Button>
							</div>
						{/if}
					</form>
				</Panel>
			{/if}
		</div>
	</div>
</div>
