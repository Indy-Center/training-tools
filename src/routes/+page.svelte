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
	// The open-request views are still drawn in the old parts until they move.
	import LegacyButton from '$lib/components/ui/Button.svelte';
	import LegacyPanel from '$lib/components/ui/Panel.svelte';
	import LegacyCopyPanel from '$lib/components/content/CopyPanel.svelte';
	import EnrollmentForm from './EnrollmentForm.svelte';
	import RequestDetails from './RequestDetails.svelte';
	import { loginUrl } from '$lib/identity-links';
	import { page } from '$app/state';
	import { onMount } from 'svelte';
	import { browserDraftStorage, dropEnrollDraft } from '$lib/enrollment-form';
	import { findCourse, formatWeeksRange } from '$lib/courses';
	import { fillCopy, SHARED_COPY, TRAINING_COPY, TRAINING_TEXT } from '$lib/content/training';
	import { NOTIFICATION_LABELS } from '$lib/enrollment-status';
	import { formatCardDate } from '$lib/format';
	import {
		consolidationHoursText,
		homePanels,
		isNoRequestFlow,
		keepsOldParts,
		type HomePanel
	} from '$lib/home-panels';
	import IconAccountClock from '~icons/mdi/account-clock';
	import IconBook from '~icons/mdi/book-open-variant';
	import IconCertificate from '~icons/mdi/certificate';
	import IconOpenInNew from '~icons/mdi/open-in-new';
	import IconPause from '~icons/mdi/pause-circle-outline';
	import IconRestore from '~icons/mdi/restore';
	import IconSchool from '~icons/mdi/school';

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

	/** "Jo Rivera (JR)", or just what the board holds when it is not one of our teachers. */
	function assigneeLabel(assignee: { value: string; name: string | null } | null): string {
		if (!assignee) return TRAINING_TEXT.notAssignedYet;
		return assignee.name ? `${assignee.name} (${assignee.value})` : assignee.value;
	}
</script>

<svelte:head>
	<title>Indy Center | Training</title>
	<meta
		name="description"
		content="Controller training at Indy Center — enroll and track your progress."
	/>
</svelte:head>

<!-- A label and its value, for the data an open request's view draws beside its copy. -->
{#snippet fact(label: string, value: string)}
	<div class="flex items-center justify-between gap-4 px-4 py-3">
		<dt class="text-gray-400">{label}</dt>
		<dd class="text-right font-medium text-white">{value}</dd>
	</div>
{/snippet}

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
			{:else}
				<div class="max-w-3xl space-y-6">
					{@render openRequest()}
				</div>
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

<!-- An open request, or one in its restore window: today's views, in the old parts until they move. -->
{#snippet openRequest()}
	{#if data.flow === 'left-home-roster' && data.request}
		<!-- Removed because they left the home roster, and still restorable.
		     Ahead of the status, which reads `removed` here. -->
		<LegacyCopyPanel
			copy={fillCopy(TRAINING_COPY['left-home-roster'], {
				course: findCourse(data.request.course)?.label ?? data.request.course,
				restoreBy: data.request.restoreBy
					? formatCardDate(data.request.restoreBy, 'long')
					: 'the end of your 30 days'
			})}
			icon={IconPause}
		/>
	{:else if data.flow === 'back-on-home-roster' && data.request}
		<!-- The same request, its student home again: the next pass restores it. -->
		<LegacyCopyPanel
			copy={fillCopy(TRAINING_COPY['back-on-home-roster'], {
				course: findCourse(data.request.course)?.label ?? data.request.course
			})}
			icon={IconRestore}
		/>
	{:else if data.request}
		<!-- A request is open: where it stands, whatever else has changed. -->
		{@const request = data.request}
		{@const course = findCourse(request.course)}

		{#if request.status === 'waitlist'}
			<LegacyCopyPanel copy={TRAINING_COPY.waitlist} icon={IconAccountClock}>
				{#if request.waitlist}
					<dl class="divide-y divide-slate-700/60 rounded-lg border border-slate-700/60">
						{@render fact(
							'Your place',
							`#${request.waitlist.ahead + 1} of ${request.waitlist.waiting} waiting`
						)}
						{#if course?.estimatedWeeks}
							{@render fact(
								'Course length, once you start',
								formatWeeksRange(course.estimatedWeeks) ?? ''
							)}
						{/if}
						{#if request.notificationPreference}
							{@render fact(
								"We'll contact you by",
								NOTIFICATION_LABELS[request.notificationPreference]
							)}
						{/if}
					</dl>
				{/if}
			</LegacyCopyPanel>
		{:else if request.status === 'in-training'}
			<LegacyCopyPanel copy={TRAINING_COPY['in-training']} icon={IconSchool}>
				<dl class="divide-y divide-slate-700/60 rounded-lg border border-slate-700/60">
					{@render fact('Your teacher', assigneeLabel(request.teacher))}
				</dl>
			</LegacyCopyPanel>

			<!-- Scheduling and the student's next lesson belong between these two
			     panels once lessons are recorded here. -->

			<LegacyPanel title="Your course" icon={IconBook}>
				<div class="space-y-4 px-4 py-5 text-sm text-gray-300">
					<div>
						<div class="font-medium text-white">{course?.label ?? request.course}</div>
						{#if course}
							<p class="mt-0.5 text-gray-400">{course.description}</p>
						{/if}
					</div>
					{#if course?.estimatedWeeks}
						<p>
							Takes about
							<span class="font-medium text-white">{formatWeeksRange(course.estimatedWeeks)}</span>,
							assuming one lesson a week.
						</p>
					{/if}
					{#if request.moodleUrl}
						<LegacyButton href={request.moodleUrl} target="_blank" rel="noopener noreferrer">
							<IconSchool class="h-5 w-5" />
							{TRAINING_TEXT.openCourseButton}
							<IconOpenInNew class="h-4 w-4" />
						</LegacyButton>
					{:else}
						<p class="text-gray-400">{TRAINING_TEXT.noCourseLink}</p>
					{/if}
				</div>
			</LegacyPanel>
		{:else if request.status === 'rating-exam'}
			<LegacyCopyPanel copy={TRAINING_COPY['rating-exam']} icon={IconCertificate}>
				<dl class="divide-y divide-slate-700/60 rounded-lg border border-slate-700/60">
					{@render fact('Your examiner', assigneeLabel(request.instructor))}
				</dl>
			</LegacyCopyPanel>
		{:else if request.status === 'needs-catp'}
			<LegacyCopyPanel copy={TRAINING_COPY['needs-catp']} icon={IconSchool} />
		{:else}
			<LegacyCopyPanel copy={TRAINING_COPY['certification-update']} icon={IconCertificate} />
		{/if}

		<RequestDetails {request} error={form?.formError} />
	{/if}
{/snippet}
