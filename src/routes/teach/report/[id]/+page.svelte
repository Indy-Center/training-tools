<script lang="ts">
	import { tick, untrack } from 'svelte';
	import { enhance } from '$app/forms';
	import { page } from '$app/state';
	import {
		Alert,
		Breadcrumbs,
		Button,
		Checkbox,
		ChoiceCard,
		Combobox,
		DateTimeInput,
		DescriptionList,
		Field,
		Fieldset,
		Icon,
		Input,
		Link,
		Member,
		PageHeader,
		Panel,
		Position,
		Select,
		Text,
		Textarea,
		Time,
		confirmAction,
		setPositions
	} from '@indy-center/centerline-svelte';
	import { mdiClipboardTextClock } from '@mdi/js';
	import {
		DRAFT_FIELDS,
		EXAM_RESULT_DETAILS,
		FINISH_LABELS,
		MAX_LESSON_LENGTH,
		MAX_NOTES_LENGTH,
		SESSION_LOCATIONS,
		inPageOrder,
		positionOptions,
		reportConfirmation,
		reportDraft,
		type PositionOption,
		type ReportDraft,
		type ReportField,
		type ReportValues
	} from '$lib/ctrs';
	import type { AfterTraining } from '$lib/course-completion';

	let { data, form } = $props();

	// The catalogue's positions, for every `Position` on the page.
	setPositions(() => data.positions);

	const live = $derived(data.mode === 'live');
	const testMode = $derived(data.mode === 'test');

	/** What was typed, after an answer from the server; else a fresh form. A draft fills it once loaded. */
	const initial: ReportValues = untrack(() => form?.values ?? data.blank);
	let f = $state({
		start: initial.start,
		duration: initial.duration,
		location: initial.location,
		score: initial.score,
		lesson: initial.lesson,
		notes: initial.notes
	});

	/** The position picked: one of the catalogue's, or a callsign as typed. */
	let position = $state<PositionOption | null>(optionFor(initial.position));

	/** The option for a callsign kept in a draft or sent back by the server. */
	function optionFor(callsign: string): PositionOption | null {
		if (!callsign) return null;
		return (
			positionOptions(data.positions, callsign).find((option) => option.callsign === callsign) ??
			null
		);
	}

	/**
	 * A report is written over a session that can run for hours, so what has been
	 * typed is kept in this browser until it is filed: a refresh, a closed tab or
	 * an expired sign-in does not lose it. One draft per student's request.
	 *
	 * The choices that move the card (the last-session tick and the exam result)
	 * are deliberately not kept: those are made at the end, looking at the form.
	 */
	const draftKey = $derived(`training-report:${page.params.id}`);
	let draftSavedAt = $state<number | null>(null);
	/** Set by the first edit, so a draft is only saved once something was typed. */
	let edited = $state(false);

	// Browser storage can be unavailable or full; a draft is a convenience, so
	// every use of it fails quietly.
	$effect(() => {
		if (form) return;
		try {
			const stored = JSON.parse(localStorage.getItem(draftKey) ?? 'null');
			if (!stored?.values || typeof stored.savedAt !== 'number') return;
			const draft = reportDraft(stored.values);
			const { position: callsign, ...rest } = draft;
			Object.assign(f, rest);
			if (callsign !== undefined) position = optionFor(callsign);
			draftSavedAt = stored.savedAt;
		} catch {
			draftSavedAt = null;
		}
	});

	$effect(() => {
		const values: ReportDraft = { ...f, position: position?.callsign ?? '' };
		if (!edited) return;
		const kept = Object.fromEntries(DRAFT_FIELDS.map((field) => [field, values[field] ?? '']));
		try {
			localStorage.setItem(draftKey, JSON.stringify({ values: kept, savedAt: Date.now() }));
		} catch {
			// Nothing to do: the form still works without it.
		}
	});

	function clearDraft() {
		draftSavedAt = null;
		edited = false;
		try {
			localStorage.removeItem(draftKey);
		} catch {
			// As above.
		}
	}

	function startOver() {
		clearDraft();
		const blank = data.blank;
		f = {
			start: blank.start,
			duration: blank.duration,
			location: blank.location,
			score: blank.score,
			lesson: blank.lesson,
			notes: blank.notes
		};
		position = null;
	}

	let sending = $state(false);

	/** Which ending is ticked, if any: it moves the card, so sending asks first. */
	let finish = $state<AfterTraining | ''>((initial.finish as AfterTraining) || '');

	/** The examiner's result, if one is chosen: it moves the card too. */
	let otsStatus = $state(initial.otsStatus || '0');
	/** Short, for the cards; `OTS_STATUSES` has the long form VATUSA's record uses. */
	const EXAM_RESULT_LABELS: Record<number, string> = {
		0: 'Not an exam',
		1: 'Passed',
		2: 'Not passed'
	};
	const EXAM_RESULT_CARD_DETAILS: Record<number, string> = {
		0: 'An ordinary session: their enrollment does not change.',
		1: EXAM_RESULT_DETAILS.passed,
		2: EXAM_RESULT_DETAILS['not-passed']
	};
	const examResult = $derived(
		otsStatus === '1' ? 'passed' : otsStatus === '2' ? 'not-passed' : null
	);

	/** `checkReport`'s problems, down the page. */
	const problems = $derived(inPageOrder(form?.problems ?? []));
	const errorFor = (field: ReportField) =>
		problems.find((problem) => problem.field === field)?.message;

	/** The positions offered for what is typed in the box. */
	const searchPositions = (query: string) => positionOptions(data.positions, query);

	/** A summary link: to its control, in view, without changing the address. */
	function jump(event: MouseEvent, field: ReportField) {
		event.preventDefault();
		const control = document.getElementById(field);
		control?.scrollIntoView({ block: 'center' });
		control?.focus({ preventScroll: true });
	}
</script>

<svelte:head>
	<title>Training report for {data.student.name} | Training | Indy Center</title>
</svelte:head>

<div class="flex max-w-3xl flex-col gap-6">
	<div>
		<Breadcrumbs
			items={[
				{ href: '/teach', label: 'Teach' },
				{ href: page.url.pathname, label: 'Training report' }
			]}
			class="mb-4"
		/>
		<PageHeader title="Training report">Filed in VATUSA's training records (CTRS)</PageHeader>
	</div>

	{#if !data.keySet}
		<Alert level="caution">
			No VATUSA API key is set, so a report cannot be filed from here yet.
		</Alert>
	{:else if data.mode === 'test'}
		<Alert level="caution">
			Test mode: VATUSA checks the report and says whether it would take it, but nothing is saved.
		</Alert>
	{/if}

	{#if form?.errors}
		<!-- The whole report refused, or not known to be filed. The form keeps what was typed. -->
		<Alert level="danger" id="report-result" tabindex={-1} class="outline-none">
			{form.errors.join(' ')}
		</Alert>
	{:else if form?.tested}
		<Alert level="success" id="report-result" tabindex={-1} class="outline-none">
			VATUSA would accept this report. Nothing was saved.
		</Alert>
	{:else if problems.length > 0}
		<Alert
			level="danger"
			title={problems.length === 1
				? 'One answer needs fixing'
				: `${problems.length} answers need fixing`}
		>
			<ul class="mt-1 list-disc pl-5">
				{#each problems as problem (problem.message)}
					<li>
						{#if problem.field}
							{@const field = problem.field}
							<Link href="#{field}" onclick={(event: MouseEvent) => jump(event, field)}>
								{problem.message}
							</Link>
						{:else}
							{problem.message}
						{/if}
					</li>
				{/each}
			</ul>
		</Alert>
	{/if}

	<!-- overflow-visible: Centerline's Combobox draws its list inside the panel, which clips it. Drop
	     this when Centerline draws the list in the top layer. The panel's header has no background, so
	     the rounded corners need no clip. -->
	<Panel title="Session" level={2} class="overflow-visible!">
		{#snippet icon()}<Icon path={mdiClipboardTextClock} />{/snippet}
		<form
			method="POST"
			action="?/submit"
			novalidate
			class="flex flex-col gap-6"
			oninput={() => (edited = true)}
			onchange={() => (edited = true)}
			use:enhance={async ({ cancel }) => {
				const question = live
					? reportConfirmation({
							name: data.student.name,
							course: data.student.course,
							finish: finish || null,
							examResult
						})
					: null;
				if (question && !(await confirmAction({ ...question, danger: true }))) return cancel();

				sending = true;
				return async ({ result, update }) => {
					// Filed: the redirect back to /teach is the only success.
					if (result.type === 'redirect') clearDraft();
					// Never cleared: a refused report is corrected, not retyped.
					await update({ reset: false });
					sending = false;
					await tick();
					if (result.type === 'failure' && result.data?.problems) {
						const first = inPageOrder(
							result.data.problems as { field: ReportField | null; message: string }[]
						).find((problem) => problem.field);
						if (first?.field) document.getElementById(first.field)?.focus();
					} else if (result.type === 'failure' || result.type === 'success') {
						document.getElementById('report-result')?.focus();
					}
				};
			}}
		>
			{#if draftSavedAt !== null && !form}
				<div class="flex flex-wrap items-center gap-x-3 gap-y-1">
					<Text>
						Picked up where you left off (saved <Time value={draftSavedAt} show="datetime" />).
					</Text>
					<Button size="sm" variant="secondary" onclick={startOver}>Start over</Button>
				</div>
			{/if}

			<!-- Who it is about and who is filing it: fixed, and decided by the server. -->
			<DescriptionList terms="fit">
				<div>
					<dt>Student</dt>
					<dd>
						<Member
							name={data.student.name}
							cid={data.student.cid}
							href="/students/{data.student.cid}"
						/>
					</dd>
				</div>
				<div>
					<dt>Filed by</dt>
					<dd><Member name={data.instructor.name} cid={data.instructor.cid} /></dd>
				</div>
			</DescriptionList>

			<div class="grid gap-x-4 gap-y-6 sm:grid-cols-2">
				<Field label="Started" error={errorFor('start')} required id="start" class="sm:col-span-2">
					{#snippet children(control)}
						<DateTimeInput {...control} name="start" bind:value={f.start} />
					{/snippet}
				</Field>
				<Field label="Duration" error={errorFor('duration')} required id="duration">
					{#snippet children(control)}
						<Input
							{...control}
							name="duration"
							inputmode="numeric"
							placeholder="01:00"
							class="font-mono"
							bind:value={f.duration}
						/>
					{/snippet}
				</Field>
				<Field label="Position" error={errorFor('position')} required id="position">
					{#snippet children(control)}
						<Combobox
							{...control}
							name="position"
							options={searchPositions}
							getText={(option: PositionOption) => option.callsign}
							getKey={(option: PositionOption) => option.callsign}
							bind:value={position}
						>
							{#snippet option(option: PositionOption)}
								{#if option.typed}
									<span class="font-mono">{option.callsign}</span>
									<span class="ml-2 text-sm text-muted-foreground">as typed</span>
								{:else}
									<Position
										callsign={option.callsign}
										show={['shortName', 'callsign']}
										layout="inline"
									/>
								{/if}
							{/snippet}
						</Combobox>
					{/snippet}
				</Field>
				<Field label="Where" error={errorFor('location')} required id="location">
					{#snippet children(control)}
						<Select {...control} name="location" bind:value={f.location}>
							{#each SESSION_LOCATIONS as choice (choice.value)}
								<option value={String(choice.value)}>{choice.label}</option>
							{/each}
						</Select>
					{/snippet}
				</Field>
				<Field label="Progress" error={errorFor('score')} id="score">
					{#snippet children(control)}
						<Select {...control} name="score" bind:value={f.score}>
							<option value="">Not given</option>
							{#each ['1', '2', '3', '4', '5'] as score (score)}
								<option value={score}>{score}</option>
							{/each}
						</Select>
					{/snippet}
				</Field>
				<Field label="Lesson number" error={errorFor('lesson')} required id="lesson">
					{#snippet children(control)}
						<Input
							{...control}
							name="lesson"
							maxlength={MAX_LESSON_LENGTH}
							placeholder="A-GC-2"
							class="font-mono uppercase"
							bind:value={f.lesson}
						/>
					{/snippet}
				</Field>
			</div>

			<Field
				label="Notes"
				hint="Please describe all areas you gave training on. The students have access to these notes."
				error={errorFor('notes')}
				required
				id="notes"
			>
				{#snippet children(control)}
					<Textarea
						{...control}
						name="notes"
						rows={10}
						maxlength={MAX_NOTES_LENGTH}
						placeholder="What was covered and how it went."
						bind:value={f.notes}
					/>
				{/snippet}
			</Field>

			{#if data.otsChoices.length > 1}
				<!-- Only the examiner has a result to give, and giving one moves the card. -->
				<Fieldset
					legend="Rating exam result"
					hint={testMode ? 'In test mode the enrollment is not updated either.' : undefined}
					required
				>
					<div class="grid gap-3 sm:grid-cols-3">
						{#each data.otsChoices as choice (choice.value)}
							<ChoiceCard
								type="radio"
								name="otsStatus"
								value={String(choice.value)}
								label={EXAM_RESULT_LABELS[choice.value]}
								bind:group={otsStatus}
							>
								{EXAM_RESULT_CARD_DETAILS[choice.value]}
							</ChoiceCard>
						{/each}
					</div>
				</Fieldset>
			{:else if data.resultRefused}
				<!-- The examiner on the card, kept from the result by the 40% rule. -->
				<p class="text-sm text-muted-foreground">{data.resultRefused}</p>
			{/if}

			{#if data.finishChoices.length > 0}
				<!-- Ends the training with this report. One box for a standard course;
				     Custom Training has both endings, and a box each, only one of which holds. -->
				<Fieldset
					legend="Was this their last session?"
					hint={testMode ? 'In test mode the enrollment is not updated either.' : undefined}
				>
					{#each data.finishChoices as choice (choice)}
						<Checkbox
							label={FINISH_LABELS[choice].label}
							name="finish"
							value={choice}
							checked={finish === choice}
							onchange={(event: Event & { currentTarget: HTMLInputElement }) =>
								(finish = event.currentTarget.checked ? choice : '')}
						>
							{FINISH_LABELS[choice].detail(data.student.course)}
						</Checkbox>
					{/each}
				</Fieldset>
			{/if}

			<div class="flex flex-wrap items-center gap-3 border-t border-border pt-6">
				<Button type="submit" busy={sending} busyLabel="Sending" disabled={!data.keySet}>
					{data.mode === 'test' ? 'Check with VATUSA' : 'File report'}
				</Button>
				<Button href="/teach" variant="secondary">Cancel</Button>
				{#if data.finishChoices.length === 0 && !examResult}
					<Text size="small">This does not change the student's enrollment.</Text>
				{/if}
			</div>
		</form>
	</Panel>
</div>
