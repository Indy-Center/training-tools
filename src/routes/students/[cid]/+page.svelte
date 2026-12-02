<script lang="ts">
	import { enhance } from '$app/forms';
	import type { SubmitFunction } from '@sveltejs/kit';
	import {
		Alert,
		Badge,
		Breadcrumbs,
		Button,
		ChoiceCard,
		Credential,
		EmptyState,
		Fieldset,
		Icon,
		Link,
		Panel,
		Table,
		Text,
		Th,
		Time,
		type BadgeVariant
	} from '@indy-center/centerline-svelte';
	import { mdiCertificate, mdiOpenInNew, mdiSchool, mdiSeal } from '@mdi/js';
	import PersonHeader from '$lib/components/PersonHeader.svelte';
	import Timeline from '$lib/components/Timeline.svelte';
	import TrainingRecords from '$lib/components/TrainingRecords.svelte';
	import { findCredential } from '$lib/certifications';
	import type { StudentEnrollment } from '$lib/server/student-page';
	import { REQUEST_STATUS } from '../status';

	let { data, form } = $props();

	const person = $derived(data.person);
	const vatusa = $derived(`https://www.vatusa.net/legacy/mgt/controller/${person.cid}`);
	const crumbs = $derived(
		data.viewer === 'staff'
			? [
					{ href: '/students', label: 'Students' },
					{ href: `/students/${person.cid}`, label: person.name }
				]
			: [
					{ href: '/teach', label: 'Teach' },
					{ href: `/students/${person.cid}`, label: person.name }
				]
	);

	// The choice is the page's own until it is saved; a save reloads it.
	let certification = $derived(('certification' in data ? data.certification : null) ?? '');
	let saving = $state<string | null>(null);

	function submitting(what: string): SubmitFunction {
		return () => {
			saving = what;
			return async ({ update }) => {
				await update({ reset: false });
				saving = null;
			};
		};
	}

	const name = (code: string) => findCredential(code)?.name ?? null;
</script>

<svelte:head>
	<title>{person.name} | Training | Indy Center</title>
</svelte:head>

{#snippet course(enrollment: StudentEnrollment)}
	<span class="inline-flex flex-wrap items-center gap-2">
		<Badge size="sm">{enrollment.course}</Badge>
		{#if enrollment.href}
			<Link href={enrollment.href}>{enrollment.courseName}</Link>
		{:else}
			<span>{enrollment.courseName}</span>
		{/if}
	</span>
{/snippet}
{#snippet status(enrollment: StudentEnrollment)}
	<Badge
		size="sm"
		pill
		variant={(REQUEST_STATUS[enrollment.status]?.[1] ?? 'gray') as BadgeVariant}
	>
		{REQUEST_STATUS[enrollment.status]?.[0] ?? enrollment.status}
	</Badge>
{/snippet}
{#snippet since(enrollment: StudentEnrollment)}
	{#if enrollment.since}<Time value={enrollment.since} show="date" />{:else}&ndash;{/if}
{/snippet}
{#snippet card(enrollment: StudentEnrollment)}
	{#if enrollment.key}<span class="font-mono">{enrollment.key}</span>{:else}Not filed yet{/if}
{/snippet}

<div class="mx-auto w-full max-w-7xl px-4 pt-8 pb-16">
	<Breadcrumbs items={crumbs} class="mb-4" />
	<PersonHeader
		name={person.name}
		cid={person.cid}
		rating={person.rating}
		about={person.about}
		class="mb-6"
	>
		{#snippet children()}
			{#if 'email' in person}
				{#if person.email}
					<Link href="mailto:{person.email}">{person.email}</Link>
				{:else}
					<span class="text-muted-foreground">Recorded the first time they sign in here</span>
				{/if}
			{/if}
		{/snippet}
		{#snippet actions()}
			<div class="flex flex-wrap gap-2">
				{#if data.teacherPage}
					<Button variant="secondary" href="/teachers/{person.cid}">Teacher page</Button>
				{/if}
				<Button
					variant="secondary"
					href={vatusa}
					target="_blank"
					rel="noopener noreferrer"
					class="inline-flex items-center gap-1"
				>
					VATUSA management<Icon path={mdiOpenInNew} /><span class="sr-only">(new tab)</span>
				</Button>
				<Button
					variant="secondary"
					href="{vatusa}#exams"
					target="_blank"
					rel="noopener noreferrer"
					class="inline-flex items-center gap-1"
				>
					Academy transcript<Icon path={mdiOpenInNew} /><span class="sr-only">(new tab)</span>
				</Button>
			</div>
		{/snippet}
	</PersonHeader>

	{#if form?.formError}
		<Alert level="danger" class="mb-6">{form.formError}</Alert>
	{/if}

	<div class="grid items-start gap-6 lg:grid-cols-3">
		<div class="flex min-w-0 flex-col gap-6 lg:col-span-2">
			<Timeline
				entries={data.timeline}
				names={data.names}
				commentAction={data.comments ? '?/comment' : undefined}
				commentError={form?.commentError}
			/>

			<Panel title="Enrollments" level={2} flush>
				{#snippet icon()}<Icon path={mdiSchool} />{/snippet}
				{#if data.enrollments.length === 0}
					<EmptyState size="inline" class="px-4 py-6">No requests for training.</EmptyState>
				{:else}
					<div class="hidden md:block">
						<Table hideCaption>
							{#snippet caption()}{person.name}’s enrollments, newest first{/snippet}
							<thead>
								<tr>
									<Th scope="col">Course</Th>
									<Th scope="col">Status</Th>
									<Th scope="col">Teacher</Th>
									<Th scope="col">Requested</Th>
									<Th scope="col">Since</Th>
									<Th scope="col">Card</Th>
								</tr>
							</thead>
							<tbody>
								{#each data.enrollments as enrollment, index (index)}
									<tr>
										<Th scope="row">{@render course(enrollment)}</Th>
										<td>{@render status(enrollment)}</td>
										<td>{enrollment.teacher ?? '–'}</td>
										<td class="whitespace-nowrap">
											<Time value={enrollment.requestedAt} show="date" />
										</td>
										<td class="whitespace-nowrap">{@render since(enrollment)}</td>
										<td>{@render card(enrollment)}</td>
									</tr>
								{/each}
							</tbody>
						</Table>
					</div>
					<ul class="divide-y divide-border md:hidden">
						{#each data.enrollments as enrollment, index (index)}
							<li class="flex flex-col gap-1 px-4 py-3">
								<div class="flex flex-wrap items-center justify-between gap-2">
									{@render course(enrollment)}{@render status(enrollment)}
								</div>
								<Text size="small" class="text-muted-foreground">
									Requested <Time value={enrollment.requestedAt} show="date" /> · since {@render since(
										enrollment
									)}{#if enrollment.teacher}{' '}· {enrollment.teacher}{/if} · {@render card(
										enrollment
									)}
								</Text>
							</li>
						{/each}
					</ul>
				{/if}
			</Panel>

			<TrainingRecords records={data.records} />
		</div>

		<div class="flex min-w-0 flex-col gap-6">
			{#if data.viewer === 'staff' && 'endorsements' in data}
				<Panel title="Certification" level={2}>
					{#snippet icon()}<Icon path={mdiCertificate} />{/snippet}
					{#if data.needsReview}
						<Alert level="caution" class="mb-4">
							A certification here was worked out automatically rather than read from the rating
							table. Confirm it against the timeline and set it explicitly.
						</Alert>
					{/if}
					<form
						method="POST"
						action="?/setCertification"
						use:enhance={submitting('certification')}
						class="flex flex-col gap-4"
					>
						<Fieldset legend="{person.name}’s certification">
							{#each data.certifications as choice (choice.code)}
								<ChoiceCard
									type="radio"
									label="{choice.name} ({choice.code})"
									name="certification"
									value={choice.code}
									bind:group={certification}
								>
									{choice.description}
								</ChoiceCard>
							{/each}
							<ChoiceCard
								type="radio"
								label="No certification"
								name="certification"
								value=""
								bind:group={certification}
							/>
						</Fieldset>
						<div>
							<Button type="submit" busy={saving === 'certification'} busyLabel="Saving">
								Save certification
							</Button>
						</div>
					</form>
				</Panel>

				<Panel title="Endorsements" level={2}>
					{#snippet icon()}<Icon path={mdiSeal} />{/snippet}
					<Text size="small" class="mb-4 text-muted-foreground">
						Held alongside a certification rather than replacing it.
					</Text>
					<ul class="flex flex-col gap-3">
						{#each data.endorsements as endorsement (endorsement.code)}
							<!-- One they cannot hold cannot be granted; the action refuses it too. -->
							{@const blocked = !endorsement.held && !endorsement.eligible}
							<li
								class="flex items-start justify-between gap-3 rounded-lg border border-border px-4 py-3"
							>
								<div class="min-w-0">
									<div class="flex flex-wrap items-center gap-2">
										<span class="font-medium">{endorsement.name}</span>
										<Credential code={endorsement.code} kind="endorsement" />
									</div>
									<Text size="small" class="mt-1 text-muted-foreground">
										{endorsement.description}
									</Text>
									{#if blocked}
										<Text size="small" class="mt-1 text-muted-foreground">
											Can only be held with {endorsement.requires}.
										</Text>
									{/if}
								</div>
								<form
									method="POST"
									action="?/toggleEndorsement"
									use:enhance={submitting(endorsement.code)}
								>
									<input type="hidden" name="endorsement" value={endorsement.code} />
									<Button
										type="submit"
										size="sm"
										variant="secondary"
										disabled={blocked}
										busy={saving === endorsement.code}
										busyLabel="Saving"
									>
										{endorsement.held ? 'Remove' : 'Grant'}<span class="sr-only"
											>, {endorsement.name}</span
										>
									</Button>
								</form>
							</li>
						{/each}
					</ul>
				</Panel>
			{:else if data.holds}
				<Panel title="Holds" level={2}>
					{#snippet icon()}<Icon path={mdiCertificate} />{/snippet}
					{#if data.holds.certification || data.holds.endorsements.length}
						<span class="flex flex-wrap gap-2">
							{#if data.holds.certification}
								<Credential
									code={data.holds.certification}
									name={name(data.holds.certification)}
									kind="certification"
									focusable
								/>
							{/if}
							{#each data.holds.endorsements as code (code)}
								<Credential {code} name={name(code)} kind="endorsement" focusable />
							{/each}
						</span>
					{:else}
						<Text class="text-muted-foreground">No certification</Text>
					{/if}
				</Panel>
			{/if}
		</div>
	</div>
</div>
