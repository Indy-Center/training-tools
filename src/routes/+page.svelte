<script lang="ts">
	import {
		Alert,
		Button,
		EmptyState,
		Icon,
		Link,
		PageHeader,
		PageHero,
		Panel,
		ProgressBar,
		Text
	} from '@indy-center/centerline-svelte';
	import {
		mdiAccountCircle,
		mdiAccountSwitch,
		mdiAirplaneTakeoff,
		mdiClockOutline,
		mdiSchool,
		mdiStarOutline
	} from '@mdi/js';
	import CopyPanel from '$lib/components/CopyPanel.svelte';
	import NewTabMark from '$lib/components/NewTabMark.svelte';
	import PageColumns from '$lib/components/PageColumns.svelte';
	// A request at Audit is still drawn in the old parts until it moves.
	import LegacyCopyPanel from '$lib/components/content/CopyPanel.svelte';
	import EnrollmentForm from './EnrollmentForm.svelte';
	import OwnRequest from './OwnRequest.svelte';
	import RequestDetails from './RequestDetails.svelte';
	import { loginUrl } from '$lib/identity-links';
	import { page } from '$app/state';
	import { onMount } from 'svelte';
	import { browserDraftStorage, dropEnrollDraft } from '$lib/enrollment-form';
	import { findCourse } from '$lib/courses';
	import { SHARED_COPY, TRAINING_COPY, TRAINING_TEXT } from '$lib/content/training';
	import {
		consolidationHoursText,
		homePanels,
		isNoRequestFlow,
		keepsOldParts,
		type HomePanel
	} from '$lib/home-panels';
	import IconCertificate from '~icons/mdi/certificate';

	let { data, form } = $props();

	let returnUrl = $derived(page.url.href);

	// With no open request: which panels, and in which column.
	let panels = $derived(
		data.flow && isNoRequestFlow(data.flow)
			? homePanels({ flow: data.flow, tier2Due: data.tier2Due })
			: null
	);

	// What the enrol form offers; with none, the view says there is no next course.
	let enrollCourses = $derived(data.courseOptions.flatMap((code) => findCourse(code) ?? []));
	let offersCourse = $derived(enrollCourses.length > 0 && !!data.enroll);
	let showsEnrollForm = $derived(panels?.main === 'enroll' && offersCourse);

	// A draft kept across an expired sign-in is for the form alone: any other
	// view of this page throws it away unused. (The form reads it itself.)
	onMount(() => {
		if (!showsEnrollForm) dropEnrollDraft(browserDraftStorage());
	});

	// The old, dark-only parts still showing keep the whole signed-in body dark, in both schemes.
	let oldParts = $derived(data.flow ? keepsOldParts(data.flow) : false);
</script>

<svelte:head>
	<title>Training | Indy Center</title>
	<meta
		name="description"
		content="Controller training at Indy Center — enroll and track your progress."
	/>
</svelte:head>

{#if !data.user || !data.flow}
	<!-- Signed out: a sign-in call to action and nothing else. Everything this
	     app does needs to know who you are. -->
	<PageHero title={SHARED_COPY.signedOut.title}>
		<!-- {@html} is safe: compiled at build time from markdown in this repo. -->
		<Text lead as="div" class="mx-auto max-w-xl">{@html SHARED_COPY.signedOut.body}</Text>
		<div class="mt-8 flex justify-center">
			<Button href={loginUrl(returnUrl)} size="lg" data-sveltekit-reload>
				<Icon path={mdiAccountCircle} class="mr-2" />
				{TRAINING_TEXT.signInButton}
			</Button>
		</div>
	</PageHero>
{:else}
	<div
		data-theme={oldParts ? 'dark' : undefined}
		class={['flex w-full flex-1 flex-col', oldParts && 'bg-gray-900']}
	>
		<div class="mx-auto w-full max-w-7xl px-4 pt-8 pb-16">
			<PageHeader title="Your training" class="mb-6" />

			{#if panels}
				<PageColumns side={panels.side.length ? side : undefined}>
					{@render panel(panels.main)}
				</PageColumns>
			{:else if data.flow === 'certification-update'}
				<div class="max-w-3xl space-y-6">
					{@render auditRequest()}
				</div>
			{:else if data.request}
				<OwnRequest
					flow={data.flow}
					request={data.request}
					error={form?.formError}
					saved={form?.availabilitySaved}
				/>
			{/if}
		</div>
	</div>
{/if}

{#snippet side()}
	{#each panels?.side ?? [] as key (key)}
		{@render panel(key)}
	{/each}
{/snippet}

<!-- One panel of the views with no open request. -->
{#snippet panel(key: HomePanel)}
	{#if key === 'enroll'}
		<!-- Home controller, consolidated, with a course left to take. -->
		{#if showsEnrollForm && data.enroll}
			<EnrollmentForm
				courses={enrollCourses}
				controller={data.enroll.controller}
				credentials={data.enroll.credentials}
				{form}
			/>
		{:else}
			<Alert level="danger">{TRAINING_TEXT.noNextCourse}</Alert>
		{/if}
	{:else if key === 'consolidating'}
		<!-- Home controller with a course left to take, but not yet eligible for it. -->
		{@const consolidation = data.consolidation}
		{@const course = data.nextCourse ? findCourse(data.nextCourse) : undefined}
		{#if consolidation?.status === 'not-met'}
			<CopyPanel copy={TRAINING_COPY.consolidating} path={mdiClockOutline}>
				<ProgressBar
					label="Qualifying hours"
					value={consolidation.logged}
					max={consolidation.required}
					valueText={consolidationHoursText(consolidation)}
				/>
				{#if course}
					<p>
						Your next course: <span class="font-semibold text-foreground">{course.label}</span>
					</p>
				{/if}
			</CopyPanel>
		{:else}
			<CopyPanel copy={SHARED_COPY.consolidationUnknown} path={mdiClockOutline} />
		{/if}
	{:else if key === 'tier-2'}
		<CopyPanel copy={SHARED_COPY.tier2} path={mdiSchool} />
	{:else if key === 'extra-courses'}
		{@render extraCourses()}
	{:else if key === 'visiting-controller'}
		<!-- Rostered, but visiting. On the roster, so not a recruitment pitch. -->
		<CopyPanel copy={TRAINING_COPY['visiting-controller']} path={mdiAirplaneTakeoff} />
	{:else if key === 'transfer-or-visit'}
		<!-- A rated VATUSA controller, but not ours: the pitch is transfer or visit. -->
		<CopyPanel copy={TRAINING_COPY['transfer-or-visit']} path={mdiAccountSwitch} />
	{:else}
		<!-- Not a rated VATUSA controller yet. -->
		<CopyPanel copy={TRAINING_COPY['become-controller']} path={mdiSchool} />
	{/if}
{/snippet}

<!-- The optional courses this member may take, each its title (a link, in a new tab) and description. -->
{#snippet extraCourses()}
	<Panel title={TRAINING_COPY['extra-courses'].title} level={2}>
		{#snippet icon()}<Icon path={mdiStarOutline} />{/snippet}
		{#if data.extraCourses.length === 0}
			<EmptyState size="inline">No extra courses right now.</EmptyState>
		{:else}
			<ul class="flex flex-col gap-4">
				{#each data.extraCourses as course (course.url)}
					<li>
						<Link
							href={course.url}
							target="_blank"
							rel="noopener noreferrer"
							class="inline-flex min-h-6 items-center gap-1 font-semibold"
							>{course.title}<NewTabMark /></Link
						>
						{#if course.description}
							<p class="mt-1 text-sm">{course.description}</p>
						{/if}
					</li>
				{/each}
			</ul>
		{/if}
	</Panel>
{/snippet}

<!-- A request at Audit: today's view, in the old parts, until its own step moves it. -->
{#snippet auditRequest()}
	{#if data.request}
		<LegacyCopyPanel copy={TRAINING_COPY['certification-update']} icon={IconCertificate} />
		<RequestDetails request={data.request} error={form?.formError} />
	{/if}
{/snippet}
