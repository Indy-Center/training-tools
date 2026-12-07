<script lang="ts">
	import { enhance } from '$app/forms';
	import { onMount } from 'svelte';
	import {
		Alert,
		Button,
		ChoiceCard,
		Credential,
		Field,
		Fieldset,
		Icon,
		Link,
		Member,
		Panel,
		Prose,
		Radio,
		Rating,
		Text,
		Textarea
	} from '@indy-center/centerline-svelte';
	import { mdiClipboardText, mdiInformationOutline } from '@mdi/js';
	import CopyPanel from '$lib/components/CopyPanel.svelte';
	import { findCredential } from '$lib/certifications';
	import { formatWeeksRange, type Course } from '$lib/courses';
	import { ENROLLMENT_COPY } from '$lib/content/enrollment';
	import { SHARED_COPY, TRAINING_COPY } from '$lib/content/training';
	import { NOTIFICATION_LABELS } from '$lib/enrollment-status';
	import { NOTIFICATION_PREFERENCES } from '$lib/db/schema/enrollments';
	import {
		AGREED_ID,
		AVAILABILITY_ID,
		REFUSAL_ID,
		SIGNED_IN_AGAIN,
		browserDraftStorage,
		enrollDraftFrom,
		keepDraftAndSignIn,
		takeEnrollDraft,
		type EnrollDraft,
		answersToFix,
		answersToFixTitle,
		contactControlId,
		courseControlId,
		firstCourse,
		focusTarget,
		showsAcademyNote
	} from '$lib/enrollment-form';
	import type { ActionData } from './$types';

	type Props = {
		/**
		 * The courses on offer: usually the one that is next, sometimes two that
		 * may be taken in either order. The first is selected. Never empty.
		 */
		courses: Course[];
		controller: { cid: string; name: string; rating: string | null };
		credentials: { certification: string | null; endorsements: string[] };
		/** Where each way of contacting them would reach: their own address, and whether Discord can. */
		contact: { email: string | null; discordLinked: boolean };
		form: ActionData;
	};

	let { courses, controller, credentials, contact, form }: Props = $props();

	/** Where a member links their Discord account: their Indy Center profile. */
	const PROFILE_URL = 'https://flyindycenter.com/profile';

	let submitting = $state(false);

	let codes = $derived(courses.map((course) => course.code));

	// The first course starts chosen, or what a refused form sent back. Assigned
	// to as they pick between two.
	// Answers kept across an expired sign-in, read once when the form is shown.
	let restored = $state<EnrollDraft | null>(null);
	onMount(() => {
		const draft = takeEnrollDraft(browserDraftStorage());
		// An answer from the server is newer than a draft: the draft is only dropped.
		if (!form) restored = draft;
	});

	// What the controls start from: the server's answer, else a restored draft.
	let values = $derived(form?.values ?? restored ?? undefined);

	let chosen = $derived(firstCourse(codes, { values }));

	// The action's field errors, in page order, each linking to its control.
	let toFix = $derived(answersToFix(form, codes));

	// After a refused post, focus goes to the refusal or the first control to fix.
	$effect(() => {
		const id = focusTarget(form, codes);
		if (id) document.getElementById(id)?.focus();
	});

	function jumpTo(event: MouseEvent, id: string) {
		event.preventDefault();
		const control = document.getElementById(id);
		control?.scrollIntoView({ block: 'center' });
		control?.focus({ preventScroll: true });
	}
</script>

<!-- DEV-119: read before filling anything in, not after. The agreement stays
     last, right before submit. -->
<CopyPanel copy={TRAINING_COPY.enroll} path={mdiInformationOutline} />

{#if restored && !form}
	<Alert level="info">{SIGNED_IN_AGAIN}</Alert>
{/if}

{#if form?.formError}
	<!-- A refusal of the whole form: the message alone, focused. -->
	<Alert level="danger" id={REFUSAL_ID} tabindex={-1} class="outline-none">{form.formError}</Alert>
{:else if toFix.length}
	<Alert level="danger" title={answersToFixTitle(toFix.length)}>
		<ul class="mt-1 list-disc pl-5">
			{#each toFix as answer (answer.controlId)}
				<li>
					<Link href="#{answer.controlId}" onclick={(event) => jumpTo(event, answer.controlId)}
						>{answer.message}</Link
					>
				</li>
			{/each}
		</ul>
	</Alert>
{/if}

<!-- `novalidate`: the action's answers, not the browser's bubbles. Controls keep
     `required` for "(required)" and screen readers. -->
<form
	method="POST"
	action="?/enroll"
	novalidate
	use:enhance={({ formData }) => {
		submitting = true;
		return async ({ result, update }) => {
			// The sign-in expired under the form: keep the answers and sign in again.
			if (
				keepDraftAndSignIn(result, enrollDraftFrom(formData), browserDraftStorage(), (url) =>
					window.location.assign(url)
				)
			) {
				return;
			}
			await update();
			submitting = false;
		};
	}}
>
	<Panel title="Your training request" level={2}>
		{#snippet icon()}<Icon path={mdiClipboardText} />{/snippet}
		<div class="flex flex-col gap-6">
			<div class="flex flex-col gap-3">
				<Text size="small">
					Check this information is correct. If not, update your profile before submitting.
				</Text>
				<p class="flex flex-wrap items-center gap-2">
					<Member name={controller.name} cid={controller.cid} />
					{#if controller.rating}<Rating rating={controller.rating} focusable />{/if}
				</p>
			</div>

			<div class="flex flex-col gap-3">
				{#if credentials.certification || credentials.endorsements.length > 0}
					<!-- The basis for the course below. Without it, "your next course is X"
					     asks the student to trust a conclusion they can't check. -->
					<p class="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
						You currently hold
						{#if credentials.certification}
							<Credential
								code={credentials.certification}
								name={findCredential(credentials.certification)?.name}
								kind="certification"
							/>
						{/if}
						{#each credentials.endorsements as code (code)}
							<Credential {code} name={findCredential(code)?.name} kind="endorsement" />
						{/each}
					</p>
				{/if}

				<!-- One course is still the group's one card, chosen: the server accepts
				     only what it offers, whatever this field says. -->
				<Fieldset
					legend="Course"
					hint={courses.length > 1
						? 'You can take these in either order. Choose the one you want to start with.'
						: undefined}
					error={form?.errors?.course}
					required
				>
					<div class={['grid gap-3', courses.length > 1 && 'sm:grid-cols-2']}>
						{#each courses as course (course.code)}
							{@const courseLength = formatWeeksRange(course.estimatedWeeks)}
							<ChoiceCard
								type="radio"
								name="course"
								value={course.code}
								label={course.label}
								group={chosen}
								onchange={() => (chosen = course.code)}
								id={courseControlId(course.code)}
							>
								<span class="block">{course.description}</span>
								{#if courseLength}
									<span class="mt-2 block">
										Takes about <strong class="font-semibold text-foreground-soft"
											>{courseLength}</strong
										> once you start.
									</span>
								{/if}
							</ChoiceCard>
						{/each}
					</div>
				</Fieldset>
			</div>

			{#if showsAcademyNote(chosen)}
				<!-- Under the course it belongs to, so it follows the choice. -->
				<Alert level="info" title={SHARED_COPY.academyCourse.title}>
					<!-- {@html} is safe: compiled at build time from markdown in this repo. -->
					<Prose as="div" class="max-w-none">{@html ENROLLMENT_COPY.writtenExam}</Prose>
				</Alert>
			{/if}

			<Field
				label="Availability"
				hint="Roughly when can you train? Days of the week and times work best — include your time zone."
				error={form?.errors?.availability}
				required
				id={AVAILABILITY_ID}
			>
				{#snippet children(control)}
					<Textarea
						{...control}
						name="availability"
						rows={4}
						maxlength={1000}
						placeholder="e.g. Weeknights after 7pm eastern, and most of Sunday afternoon."
						value={values?.availability ?? ''}
					/>
				{/snippet}
			</Field>

			<Fieldset legend="Contact by" error={form?.errors?.notificationPreference} required>
				{#each NOTIFICATION_PREFERENCES as value (value)}
					<Radio
						label={NOTIFICATION_LABELS[value]}
						name="notificationPreference"
						{value}
						group={values?.notificationPreference}
						id={contactControlId(value)}
					>
						<!-- Where each would reach them, so a choice that can't is seen before it is made. -->
						{#if value === 'email'}
							{#if contact.email}
								To {contact.email}, the address on your VATSIM account.
							{:else}
								We don’t hold an email address for you yet.
							{/if}
						{:else if contact.discordLinked}
							To the Discord account linked on your Indy Center profile.
						{:else}
							<span class="text-warning">
								You have no Discord account linked, so a message can’t reach you.
								<Link href={PROFILE_URL}>Link one on your Indy Center profile</Link>, or choose
								Email.
							</span>
						{/if}
					</Radio>
				{/each}
			</Fieldset>

			<!-- Last before submit, so what they are agreeing to is what they just
			     read. The version they saw is recorded on the enrollment. -->
			<div class="flex flex-col gap-4 border-t border-border pt-6">
				<!-- {@html} is safe: compiled at build time from markdown in this repo. -->
				<Prose as="div" class="max-w-none">{@html ENROLLMENT_COPY.agreement}</Prose>
				<Fieldset legend="Agreement" error={form?.agreedError} required>
					<ChoiceCard
						type="checkbox"
						name="agreed"
						label="I've read what's asked of me."
						checked={values?.agreed ?? false}
						id={AGREED_ID}
					/>
				</Fieldset>
			</div>

			<div class="flex flex-wrap items-center gap-4">
				<Button type="submit" size="lg" busy={submitting} busyLabel="Submitting">
					<Icon path={mdiClipboardText} class="mr-2" />
					Submit training request
				</Button>
				<Text size="small">You can withdraw this at any time.</Text>
			</div>
		</div>
	</Panel>
</form>
