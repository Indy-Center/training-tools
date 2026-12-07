<script lang="ts">
	import { enhance } from '$app/forms';
	import { invalidateAll } from '$app/navigation';
	import type { SubmitFunction } from '@sveltejs/kit';
	import {
		Button,
		DropdownMenu,
		DropdownMenuItem,
		Field,
		Fieldset,
		Modal,
		Radio,
		Select,
		confirmAction
	} from '@indy-center/centerline-svelte';
	import type { AfterTraining } from '$lib/course-completion';
	import { vatusaEvaluationUrl } from '$lib/config';
	import { examResultCopy } from '$lib/exam-result';
	import { chosenStep, trainingCompleteCopy } from '$lib/mark-training-complete';
	import ReleaseExamDialog from './ReleaseExamDialog.svelte';

	/**
	 * What a teacher may do to one student, as the student-actions module
	 * offers it (`teacherOffers()`): Teach or Resume as the main button, with
	 * Change next lesson, File training report,
	 * Mark training complete and Release this exam behind its arrow; Claim, VATUSA's
	 * evaluation form, and Passed and Not passed, beside it. The page it sits on spreads `teacherActions` into its actions:
	 * each posts there, with the request's `id`.
	 */
	let {
		student,
		offer,
		choices = [],
		nextCode = null,
		links = [],
		preview = null,
		variant = 'primary'
	}: {
		student: { enrollmentId: string; cid: string; name: string; course: string };
		/** `TeacherOffers`, from the student-actions module. */
		offer: {
			teach: boolean;
			resume: { id: string; code: string | null } | null;
			changeNext: boolean;
			report: boolean;
			completeTraining: AfterTraining[] | null;
			claim: boolean;
			/** Why they can't claim it, when it is the 40% rule. */
			claimRefused: string | null;
			result: boolean;
			/** Release this exam: the examiner on the card. */
			release: boolean;
			evaluation: boolean;
		};
		/** Change next lesson's lesson plans. */
		choices?: { id: string; code: string; title: string }[];
		/** The student's next lesson plan, by code: chosen first in Change next lesson. */
		nextCode?: string | null;
		/** Pages about this student to list behind the arrow, after the actions. */
		links?: { label: string; href: string }[];
		/** What they teach next, in the library: a second button, opened in a new tab. */
		preview?: { label: string; href: string } | null;
		/** The main button and its arrow: secondary where they are not the page's main action. */
		variant?: 'primary' | 'secondary';
	} = $props();

	let busy = $state(false);
	let changing = $state(false);
	let completing = $state(false);
	let releasing = $state(false);
	let pick = $state('');
	/** Custom Training's choice in Mark training complete; empty until one is picked. */
	let step = $state('');
	const forms: Record<string, HTMLFormElement> = $state({});

	const submitted: SubmitFunction = () => {
		busy = true;
		return async ({ result, update }) => {
			await update();
			// A refused step can still have changed what is on the card.
			if (result.type !== 'success') await invalidateAll();
			changing = false;
			completing = false;
			busy = false;
		};
	};

	type Item = { label: string; href?: string; newTab?: boolean; act?: () => void };

	const more = $derived<Item[]>([
		...(offer.changeNext ? [{ label: 'Change next lesson', act: openChange }] : []),
		...(offer.report
			? [{ label: 'File training report', href: `/teach/report/${student.enrollmentId}` }]
			: []),
		...(offer.completeTraining ? [{ label: 'Mark training complete', act: openComplete }] : []),
		...(offer.release ? [{ label: 'Release this exam', act: () => (releasing = true) }] : []),
		...links
	]);

	/** Teach or Resume; else, unless Claim or the result is beside it, the first of the rest. */
	const main = $derived<Item | null>(
		offer.resume
			? {
					label: `Resume${offer.resume.code ? ` ${offer.resume.code}` : ''}`,
					href: `/teach/lesson/${offer.resume.id}`
				}
			: offer.teach
				? { label: 'Teach', href: `/teach/lesson/new?student=${student.cid}` }
				: offer.claim || offer.result
					? null
					: (more[0] ?? null)
	);
	const rest = $derived(main && main === more[0] ? more.slice(1) : more);

	function openChange() {
		pick = (choices.find((choice) => choice.code === nextCode) ?? choices[0])?.id ?? '';
		changing = true;
	}

	function openComplete() {
		step = '';
		completing = true;
	}

	const chosen = $derived(chosenStep(offer.completeTraining ?? [], step || null));
	const completeCopy = $derived(trainingCompleteCopy(student.name, student.course, chosen));

	async function post(action: string, question: Parameters<typeof confirmAction>[0]) {
		if (!(await confirmAction(question))) return;
		forms[action]?.requestSubmit();
	}

	function claim() {
		post('claimExam', {
			title: `Claim the rating exam for ${student.name}?`,
			message: 'You become their examiner, and arrange the exam with them directly.',
			confirmLabel: 'Claim this exam'
		});
	}

	function result(outcome: 'passed' | 'not-passed') {
		const copy = examResultCopy(outcome, student.name, student.course);
		post(outcome === 'passed' ? 'completeExam' : 'failExam', {
			title: copy.title,
			message: `${copy.before}\n\n${copy.bold} ${copy.after}`,
			confirmLabel: copy.confirmLabel,
			danger: copy.tone === 'danger'
		});
	}
</script>

{#each ['claimExam', 'completeExam', 'failExam'] as action (action)}
	<form
		method="POST"
		action="?/{action}"
		class="hidden"
		bind:this={forms[action]}
		use:enhance={submitted}
	>
		<input type="hidden" name="id" value={student.enrollmentId} />
	</form>
{/each}

{#snippet item(entry: Item)}
	{#if entry.href}
		<DropdownMenuItem
			href={entry.href}
			target={entry.newTab ? '_blank' : undefined}
			rel={entry.newTab ? 'noopener noreferrer' : undefined}>{entry.label}</DropdownMenuItem
		>
	{:else}
		<DropdownMenuItem onclick={entry.act} disabled={busy}>{entry.label}</DropdownMenuItem>
	{/if}
{/snippet}

<div class="flex flex-wrap items-center gap-2">
	{#if offer.claim}
		<Button {busy} onclick={claim}>Claim this exam</Button>
	{/if}
	<!--
		The result is read from VATUSA by the `ctrs records` job once the form is
		filed, so Passed and Not passed are the backup, behind the form's arrow.
	-->
	{#snippet results()}
		<DropdownMenuItem onclick={() => result('passed')} disabled={busy}>Passed</DropdownMenuItem>
		<DropdownMenuItem onclick={() => result('not-passed')} disabled={busy}
			>Not passed</DropdownMenuItem
		>
	{/snippet}
	{#if offer.evaluation}
		<div class="flex">
			<Button
				class={offer.result ? 'rounded-r-none' : undefined}
				href={vatusaEvaluationUrl(student.cid)}
				target="_blank"
				rel="noopener noreferrer">VATUSA evaluation form</Button
			>
			{#if offer.result}
				<DropdownMenu label="Record {student.name}’s exam result here" attached>
					{@render results()}
				</DropdownMenu>
			{/if}
		</div>
	{:else if offer.result}
		<DropdownMenu label="Record {student.name}’s exam result" text="Record result">
			{@render results()}
		</DropdownMenu>
	{/if}
	{#if main}
		<div class="flex">
			<Button
				{variant}
				class={rest.length ? 'rounded-r-none' : undefined}
				href={main.href}
				target={main.newTab ? '_blank' : undefined}
				rel={main.newTab ? 'noopener noreferrer' : undefined}
				onclick={main.act}
				{busy}>{main.label}</Button
			>
			{#if rest.length}
				<DropdownMenu label="More actions for {student.name}" attached {variant}>
					{#each rest as entry (entry.label)}{@render item(entry)}{/each}
				</DropdownMenu>
			{/if}
		</div>
	{:else if rest.length}
		<DropdownMenu label="Actions for {student.name}" text="Actions">
			{#each rest as entry (entry.label)}{@render item(entry)}{/each}
		</DropdownMenu>
	{/if}
	{#if preview}
		<Button variant="secondary" href={preview.href} target="_blank" rel="noopener noreferrer"
			>{preview.label}<span class="sr-only"> (opens in a new tab)</span></Button
		>
	{/if}
</div>
{#if offer.claimRefused}
	<p class="mt-2 text-sm text-muted-foreground">{offer.claimRefused}</p>
{/if}

{#if offer.release}
	<ReleaseExamDialog
		bind:open={releasing}
		bind:busy
		enrollmentId={student.enrollmentId}
		student={student.name}
	/>
{/if}

{#if offer.changeNext}
	<Modal bind:open={changing} title="Change next lesson">
		<form
			id="change-next-{student.enrollmentId}"
			method="POST"
			action="?/changeNext"
			use:enhance={submitted}
		>
			<input type="hidden" name="id" value={student.enrollmentId} />
			<Field
				label="Next lesson"
				hint="{student.name} sees this and can prepare. A lesson plan that wasn’t passed stays outstanding."
			>
				{#snippet children(control)}
					<Select {...control} name="plan" bind:value={pick}>
						{#each choices as choice (choice.id)}
							<option value={choice.id}>{choice.code} {choice.title}</option>
						{/each}
					</Select>
				{/snippet}
			</Field>
		</form>
		{#snippet actions()}
			<Button variant="secondary" onclick={() => (changing = false)}>Cancel</Button>
			<Button type="submit" form="change-next-{student.enrollmentId}" {busy}>Save</Button>
		{/snippet}
	</Modal>
{/if}

{#if offer.completeTraining}
	<Modal bind:open={completing} title={completeCopy.title}>
		<form
			id="complete-{student.enrollmentId}"
			method="POST"
			action="?/completeTraining"
			use:enhance={submitted}
		>
			<input type="hidden" name="id" value={student.enrollmentId} />
			<p>
				{completeCopy.before}
				<strong class="text-foreground">{completeCopy.bold}</strong>
				{completeCopy.after}
			</p>
			{#if offer.completeTraining.length > 1}
				<Fieldset legend="Next" class="mt-4">
					<Radio label="Rating exam required" name="next" value="rating-exam" bind:group={step} />
					<Radio
						label="No rating exam required"
						name="next"
						value="certification-update"
						bind:group={step}
					/>
				</Fieldset>
			{/if}
		</form>
		{#snippet actions()}
			<Button variant="secondary" onclick={() => (completing = false)}>Cancel</Button>
			<Button type="submit" form="complete-{student.enrollmentId}" disabled={chosen === null} {busy}
				>{completeCopy.confirmLabel}</Button
			>
		{/snippet}
	</Modal>
{/if}
