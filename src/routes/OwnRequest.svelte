<script lang="ts">
	// `/` for a student with an open request, in every status but Audit (decision 0051): what
	// to do now in the main column, and where they are beside it.
	import { enhance } from '$app/forms';
	import {
		Alert,
		Badge,
		Button,
		Chip,
		DescriptionList,
		Heading,
		Link,
		Member,
		Panel,
		Steps,
		Time,
		confirmAction
	} from '@indy-center/centerline-svelte';
	import AvailabilityDialog from '$lib/components/AvailabilityDialog.svelte';
	import { mayEditAvailability } from '$lib/enrollment';
	import { findCourse, formatWeeksRange } from '$lib/courses';
	import { hm } from '$lib/lesson-draft';
	import { libraryCourseUrl, type OutlineTitle, type OwnLessons } from '$lib/own-request';
	import { formatCardDate } from '$lib/format';
	import type { TimelineStep } from '$lib/own-timeline';
	import { RATING_EXAMS } from '$lib/teachers';
	import type { CredentialCode } from '$lib/certifications';
	import type { TrainingFlow } from '$lib/training-flow';

	/** A teacher or examiner as the student sees them: never a CID. */
	type Person = {
		name: string | null;
		initials: string | null;
		pronouns: string | null;
		/** The teacher's, from community-website. */
		bio?: string | null;
	};

	type Props = {
		flow: TrainingFlow;
		request: {
			id: string;
			course: string;
			status: string;
			availability: string | null;
			notificationPreference: string | null;
			restoreBy: string | null;
			teacher: Person | null;
			examiner: Person | null;
			waitlist: { ahead: number; waiting: number } | null;
			lessons: OwnLessons;
			timeline: TimelineStep[];
			passedLessons: boolean;
		};
		/** From a refused `?/withdraw`. */
		error?: string;
		/** From a saved `?/editAvailability`: "Saved. Sam has been told." */
		saved?: string;
	};

	let { flow, request, error, saved }: Props = $props();

	let editing = $state(false);
	let course = $derived(findCourse(request.course));
	/** "Simple Ground Control (S-GC)"; Custom Training by its name alone. */
	let courseLabel = $derived(course?.label ?? request.course);
	let weeks = $derived(formatWeeksRange(course?.estimatedWeeks ?? null));
	let waiting = $derived(flow === 'waitlist');
	/**
	 * Waiting, and once the lessons are over (the rating exam, Needs CATP), the request is the
	 * long panel, so it takes the main column.
	 */
	let requestLeads = $derived(
		flow === 'waitlist' || flow === 'rating-exam' || flow === 'needs-catp'
	);
	/** Lessons over, the last one is a line of the request like the rest: no panel of its own. */
	let last = $derived(
		flow === 'rating-exam' || flow === 'needs-catp' ? null : request.lessons.last
	);
	let next = $derived(flow === 'in-training' ? request.lessons.next : null);
	/** How staff and examiners reach them, as the sentence says it. */
	let by = $derived(
		request.notificationPreference === 'email'
			? 'email'
			: request.notificationPreference === 'discord'
				? 'Discord message'
				: null
	);
	let rating = $derived(RATING_EXAMS[request.course as CredentialCode] ?? null);

	const nameOf = (person: Person | null) => person?.name ?? person?.initials ?? null;

	// The request's steps, a line per lesson among them. Each date is a facility day, the same in
	// every zone, written as text: Steps can't take a `Time` per step from a list.
	let steps = $derived(
		request.timeline.map(({ label, state, said, date, detail, link }) => ({
			label,
			state,
			said,
			date: date ? formatCardDate(date, 'long') : null,
			detail,
			link
		}))
	);

	let withdrawWarning = $derived(
		waiting
			? 'You lose your place in line. A new request joins at the back.'
			: `Your training on this course ends${request.passedLessons ? ', and the lessons you’ve passed don’t count towards a new request' : ''}. A new request joins the waitlist at the back.`
	);
</script>

<!-- Titles only, nested, as on the gradesheet: no teacher notes. -->
{#snippet outline(items: OutlineTitle[])}
	<ul class="list-disc pl-5">
		{#each items as item, i (i)}
			<li>
				{item.title}{#if item.items.length}{@render outline(item.items)}{/if}
			</li>
		{/each}
	</ul>
{/snippet}

{#if flow === 'left-home-roster'}
	<div class="mx-auto max-w-3xl">
		<Panel title="Your request is paused" level={2}>
			<p>
				You’ve left the ZID home roster, so your {courseLabel} request is paused. Come back by {#if request.restoreBy}<Time
						value={request.restoreBy}
						show="date"
					/>{:else}the end of your 30 days{/if} to keep your place.
			</p>
		</Panel>
	</div>
{:else if flow === 'back-on-home-roster'}
	<!-- Home again, and not put back yet: usually seconds. -->
	<div class="mx-auto flex max-w-3xl flex-col gap-6">
		<Alert level="info">Welcome back to the ZID home roster. Your request is being restored.</Alert>
		<Panel title="Your request is paused" level={2}>
			<p>
				Your {courseLabel} request is going back to where it was. This usually takes a few minutes, and
				you don’t need to do anything.
			</p>
		</Panel>
	</div>
{:else}
	{#if saved}<Alert level="success" class="mb-6">{saved}</Alert>{/if}
	<AvailabilityDialog
		bind:open={editing}
		title="Your availability"
		label="When can you train?"
		hint="Days of the week and times work best. Include your time zone."
		value={request.availability}
		action="?/editAvailability"
		fields={{ id: request.id }}
	/>
	<!-- Where the request leads it takes the main column. On a phone what to know now stays first. -->
	<div
		class={['grid items-start gap-6 md:grid-cols-3', requestLeads && 'md:grid-rows-[auto_1fr]']}
	>
		<div
			class={[
				'flex min-w-0 flex-col gap-6',
				requestLeads ? 'md:col-start-3 md:row-start-1' : 'md:col-span-2'
			]}
		>
			<!-- Review the last, then prepare for the next. -->
			{#if last}
				<Panel title="Your last lesson" level={2}>
					<div class="flex flex-col gap-4">
						<div>
							<Heading level={3}>{last.code} {last.title}</Heading>
							<p class="mt-1 text-sm text-muted-foreground">
								<Time value={last.on} show="date" />{#if last.teacher}{' '}with {last.teacher}{/if}.
							</p>
						</div>
						{#if last.comments}<p class="text-sm whitespace-pre-line">{last.comments}</p>{/if}
						<div>
							<Button variant="secondary" href="/gradesheets/{last.id}">View the gradesheet</Button>
						</div>
					</div>
				</Panel>
			{/if}

			{#if flow === 'waitlist'}
				<Panel title="You’re on the waitlist" level={2}>
					<div class="flex flex-col gap-4">
						<p>
							Training staff will reach out{#if by}{' '}by {by}{/if} when a teacher is assigned.
						</p>
						{#if request.waitlist || weeks}
							<DescriptionList>
								{#if request.waitlist}
									<div>
										<dt>Your place</dt>
										<dd>#{request.waitlist.ahead + 1} of {request.waitlist.waiting} waiting</dd>
									</div>
								{/if}
								{#if weeks}
									<div>
										<dt>Course length, once you start</dt>
										<dd>{weeks}</dd>
									</div>
								{/if}
							</DescriptionList>
						{/if}
						<p class="text-sm text-muted-foreground">
							The queue is generally first come, first served, but we also take other factors into
							account.
						</p>
						<div><Button variant="secondary" href="/waitlist">See the waitlist</Button></div>
					</div>
				</Panel>
			{:else if next}
				<Panel title="Your next lesson" level={2}>
					<div class="flex flex-col gap-4">
						<div>
							<div class="flex flex-wrap items-center gap-2">
								<Heading level={3}>{next.code} {next.title}</Heading>
								{#if next.repeat}<Badge size="sm" variant="orange">Repeat</Badge>{/if}
							</div>
							<p class="mt-1 text-sm text-muted-foreground">
								{#if next.minutes !== null}About {hm(next.minutes)} with{:else}With{/if}
								{nameOf(request.teacher) ?? 'your teacher'}, who will arrange it with you.
							</p>
						</div>
						<!-- No tasks here: the library has them. -->
						{#if next.outline.length}
							<div>
								<Heading level={4}>What the lesson covers</Heading>
								<div class="mt-1 text-sm">{@render outline(next.outline)}</div>
							</div>
						{/if}
						{#if next.resources.length}
							<div>
								<Heading level={4}>Resources</Heading>
								<ul class="mt-1 flex flex-col gap-1 text-sm">
									{#each next.resources as resource (resource.url)}
										<li>
											{#if resource.linked}
												<Link href={resource.url}>{resource.title}</Link>
											{:else}
												{resource.title}
											{/if}
										</li>
									{/each}
								</ul>
							</div>
						{/if}
						<div><Button href={next.libraryUrl}>View in the library</Button></div>
					</div>
				</Panel>
			{:else if flow === 'in-training'}
				<!-- A course without gradesheets, or whose lessons can't be read now. -->
				<Panel title="You’re in training" level={2}>
					<div class="flex flex-col gap-4">
						<p>
							You have a teacher assigned. They will arrange lessons with you directly, and point
							you to the course material to work through between them.
						</p>
						<div><Button href={libraryCourseUrl(request.course)}>View in the library</Button></div>
					</div>
				</Panel>
			{:else if flow === 'rating-exam'}
				<Panel title="Your rating exam" level={2}>
					<p>
						Your training is complete and {nameOf(request.teacher) ?? 'your teacher'} has recommended
						you for the {rating ? `${rating} ` : ''}rating exam.
						{#if request.examiner}{nameOf(request.examiner)} is your examiner, and{:else}An examiner{/if}
						will contact you{#if by}{' '}by {by}{/if}.
					</p>
					<!-- The exam's own lesson plan. -->
					{#if request.lessons.examUrl}
						<div class="mt-4">
							<Button href={request.lessons.examUrl}>View in the library</Button>
						</div>
					{/if}
				</Panel>
			{:else if flow === 'needs-catp'}
				<Panel title="Further training" level={2}>
					<div class="flex flex-col gap-3">
						<p>
							The training staff are putting together a Corrective Action Training Plan (CATP) for
							you: some further training before you move on. That is a normal part of training, and
							it does not end your course.
						</p>
						<p>Your teacher will be in touch once the plan is set.</p>
					</div>
				</Panel>
			{/if}
		</div>

		{#if requestLeads}
			<div class="min-w-0 md:col-span-2 md:col-start-1 md:row-span-2 md:row-start-1">
				{@render requestPanel()}
			</div>
		{/if}
		<div class={['flex min-w-0 flex-col gap-6', requestLeads && 'md:col-start-3 md:row-start-2']}>
			{#if !requestLeads}{@render requestPanel()}{/if}
			{#if request.teacher}
				{@const teacher = request.teacher}
				<Panel title="Your teacher" level={2}>
					<p class="flex flex-wrap items-center gap-2 font-semibold text-foreground">
						{#if teacher.name}<Member name={teacher.name} />{/if}
						{#if teacher.initials}
							<Chip>{teacher.initials}<span class="sr-only">, operating initials</span></Chip>
						{/if}
					</p>
					{#if teacher.pronouns}
						<p class="text-sm text-muted-foreground">{teacher.pronouns}</p>
					{/if}
					<!-- Plain text, as they wrote it: line breaks kept, never markup. -->
					{#if teacher.bio}
						<p class="mt-3 text-sm whitespace-pre-line">{teacher.bio}</p>
					{/if}
				</Panel>
			{/if}
			<Panel title="Your availability" level={2}>
				<p class="text-sm whitespace-pre-line">{request.availability || 'Not given'}</p>
				<!-- Until training ends: not at the rating exam. -->
				{#if mayEditAvailability(request)}
					<Button variant="secondary" size="sm" class="mt-3" onclick={() => (editing = true)}
						>Edit<span class="sr-only"> your availability</span></Button
					>
				{/if}
			</Panel>
			<Panel title="Withdraw" level={2}>
				<p class="text-sm">
					Not quite ready? Withdrawing lets someone else take your place. You can submit a new
					request any time.
				</p>
				{#if error}<Alert level="danger" class="mt-3">{error}</Alert>{/if}
				<form
					method="POST"
					action="?/withdraw"
					class="mt-3"
					use:enhance={async ({ cancel }) => {
						const sure = await confirmAction({
							title: 'Withdraw this training request?',
							message: withdrawWarning,
							confirmLabel: 'Withdraw request',
							danger: true
						});
						if (!sure) cancel();
					}}
				>
					<input type="hidden" name="id" value={request.id} />
					<Button type="submit" variant="secondary" size="sm">Withdraw this request</Button>
				</form>
			</Panel>
		</div>
	</div>
{/if}

{#snippet requestPanel()}
	<Panel title="Your training request" level={2}>
		<Badge size="sm">{courseLabel}</Badge>
		{#if course}
			<p class="mt-2 mb-4 text-sm text-muted-foreground">
				{course.description}{#if weeks && (flow === 'in-training' || flow === 'waitlist')}{' '}About
					{weeks}, at one lesson a week.{/if}
			</p>
		{/if}
		<Steps {steps} aria-label="Your training request" />
		<p class="mt-5 border-t border-border pt-4 text-sm">
			<Link href="/records">All your training records</Link>
		</p>
	</Panel>
{/snippet}
