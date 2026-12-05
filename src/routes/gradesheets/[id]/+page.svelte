<script lang="ts">
	import { enhance } from '$app/forms';
	import { untrack } from 'svelte';
	import {
		Alert,
		Badge,
		Breadcrumbs,
		Button,
		DescriptionList,
		Field,
		Fieldset,
		Member,
		Modal,
		PageHeader,
		Panel,
		Radio,
		Textarea,
		Time
	} from '@indy-center/centerline-svelte';
	import type { GradesheetOutlineItem } from '$lib/db/schema/gradesheets';
	import { REASON_LABELS, isBelowMinimum } from '$lib/grading';
	import { savedNotice } from '$lib/gradesheet-saved-notice';
	import { hm } from '$lib/lesson-draft';
	import { LESSON_RESULT } from '$lib/lesson-result';
	import { LOCATION_LABELS } from '$lib/lesson-setup';

	let { data, form } = $props();

	const sheet = $derived(data.sheet);
	const result = $derived(LESSON_RESULT[sheet.result]);
	type Line = (typeof data.sheet.lines)[number];

	const low = $derived(
		sheet.lines.filter((line) => isBelowMinimum(line.mark, sheet.minimumPosition))
	);
	const unobserved = $derived(
		sheet.lines.filter((line) => line.required && line.mark === 'not-observed')
	);
	// Breadcrumbs can't show a crumb as plain text: one the viewer may not open is left out.
	const crumbs = $derived(
		data.crumbs.flatMap(({ href, label }) => (href === null ? [] : [{ href, label }]))
	);

	let scaleOpen = $state(false);

	// The void dialog: what was wrong and why, both required (the action says so too).
	const voidFormId = $props.id();
	let voiding = $state(false);
	let what = $state('');
	let why = $state('');
	let busy = $state(false);
	let refused = $state<string | undefined>();
	let errors = $state<{ what?: string; why?: string }>({});

	// Each opening starts empty, with nothing said yet.
	$effect(() => {
		if (voiding) {
			untrack(() => {
				what = '';
				why = '';
				errors = {};
				refused = undefined;
			});
		}
	});

	/** What the page tells the admin who just voided it. */
	const voidedNotice = $derived(
		form?.voided
			? [
					'The gradesheet is voided.',
					form.voided.noLongerPassed ? `${form.voided.planCode} is no longer passed.` : null,
					`${data.student.name}’s next lesson doesn’t change here.`,
					form.voided.cardStopped ? 'The card move waiting on this pass is stopped.' : null
				]
					.filter(Boolean)
					.join(' ')
			: null
	);
</script>

<svelte:head>
	<title>{sheet.planCode} gradesheet, {data.student.name} | Training | Indy Center</title>
</svelte:head>

{#snippet outline(items: GradesheetOutlineItem[])}
	<ul class="list-disc pl-5">
		{#each items as item, i (i)}
			<li>
				{item.title}
				{#if item.items.length > 0}{@render outline(item.items)}{/if}
			</li>
		{/each}
	</ul>
{/snippet}

{#snippet row(line: Line)}
	<div class="flex flex-wrap items-baseline gap-x-3 gap-y-1">
		<span class="w-16 shrink-0 font-mono text-sm text-muted-foreground">{line.number}</span>
		<span class="min-w-0 flex-1 basis-40 font-semibold text-foreground">{line.name}</span>
		{#if line.mark === 'not-observed'}
			<span class="text-sm text-muted-foreground">Not observed</span>
		{:else}
			<span class="flex items-center gap-2 text-sm">
				{#if isBelowMinimum(line.mark, sheet.minimumPosition)}
					<Badge size="sm" variant="orange">Below minimum</Badge>
				{/if}
				{#if line.mark.number !== null}
					<span class="font-mono font-semibold text-foreground">{line.mark.number}</span>
				{/if}
				<span class="text-muted-foreground">{line.mark.label}</span>
			</span>
		{/if}
	</div>
	{#if line.reason || line.comment}
		<p class="mt-1 text-sm sm:pl-19">
			{#if line.reason}<span class="font-semibold">{REASON_LABELS[line.reason]}</span
				>{#if line.comment}{': '}{/if}{/if}{line.comment}
		</p>
	{/if}
{/snippet}

<div class="mx-auto w-full max-w-7xl px-4 py-8">
	<Breadcrumbs items={crumbs} class="mb-4" />
	<PageHeader title="{sheet.planCode} {sheet.planTitle}" class="mb-6">
		<!-- Teacher and admin actions: each is a field of `data.actions` (`gradesheetActions`). -->
		{#snippet actions()}
			{#if sheet.scale.length > 0}
				<Button variant="secondary" aria-haspopup="dialog" onclick={() => (scaleOpen = true)}
					>Grading Scale</Button
				>
			{/if}
			{#if data.actions.correct}
				<Button variant="secondary" href={data.actions.correct}>Correct</Button>
			{/if}
			{#if data.actions.void}
				<Button variant="danger" aria-haspopup="dialog" onclick={() => (voiding = true)}
					>Void</Button
				>
			{/if}
		{/snippet}
	</PageHeader>

	{#if data.voided || voidedNotice}
		<div class="mb-6 flex flex-col gap-3">
			{#if voidedNotice}<Alert level="success">{voidedNotice}</Alert>{/if}
			{#if data.voided}
				<Alert level="caution" title="Voided">
					{#if data.voided.staff}
						{data.voided.by}, <Time value={data.voided.at} show="date" />. {data.voided.reason}
						{#if data.voided.wrongStudent}Filed for the wrong student.{/if}
					{:else}
						This lesson doesn’t count.
					{/if}
					Its grades don’t count towards passing or averages.
				</Alert>
			{/if}
		</div>
	{/if}

	{#if data.justCorrected || data.actions.note}
		<div class="mb-6 flex flex-col gap-3">
			{#if data.justCorrected}
				<Alert level="success">
					{savedNotice(data.student.name, data.cardStopped)}
				</Alert>
			{/if}
			{#if data.actions.note}<Alert level="info">{data.actions.note}</Alert>{/if}
		</div>
	{/if}
	{#if data.correction && (data.correction.state !== 'current' || data.correction.still.length > 0)}
		<div class="mb-6 flex flex-col gap-3">
			{#if data.correction.state === 'pending'}
				<Alert level="caution">
					VATUSA hasn’t taken the correction yet. It is sent again every 10 minutes.{data.correction
						.message
						? ` VATUSA said: ${data.correction.message}`
						: ''}
				</Alert>
			{:else if data.correction.state === 'missing'}
				<Alert level="danger">
					VATUSA no longer has this gradesheet’s record. It wasn’t filed again.
				</Alert>
			{/if}
			{#each data.correction.still as line (line)}<Alert level="info">{line}</Alert>{/each}
		</div>
	{/if}

	<div class="grid items-start gap-6 md:grid-cols-3">
		<div class="flex min-w-0 flex-col gap-6 md:order-2">
			<Panel title="Lesson" level={2}>
				<DescriptionList>
					{#if !data.voided}
						<div>
							<dt>Result</dt>
							<dd>
								{#if result.variant}
									<Badge size="sm" pill variant={result.variant}>{result.label}</Badge>
								{:else}
									{result.label}
								{/if}
								{#if sheet.repeat}<Badge size="sm" variant="gray">Repeat</Badge>{/if}
							</dd>
						</div>
					{/if}
					<div>
						<dt>Next</dt>
						<dd>{sheet.next ? `${sheet.next.code} ${sheet.next.title}` : '–'}</dd>
					</div>
					{#if !data.own}
						<div>
							<dt>Student</dt>
							<dd>
								<Member
									name={data.student.name}
									cid={data.student.cid}
									href={data.student.href ?? undefined}
								/>
							</dd>
						</div>
					{/if}
					<div>
						<dt>Teacher</dt>
						<dd>{data.teacher}</dd>
					</div>
					<div>
						<dt>When</dt>
						<dd><Time value={sheet.startedAt} show="datetime" zone="both" /></dd>
					</div>
					<div>
						<dt>Length</dt>
						<dd>{hm(sheet.durationMinutes)}</dd>
					</div>
					<div>
						<dt>Where</dt>
						<dd>{LOCATION_LABELS[sheet.location]}</dd>
					</div>
					<div>
						<dt>Position</dt>
						<dd class="font-mono">{sheet.position}</dd>
					</div>
					{#if data.corrected}
						<div>
							<dt>Corrected</dt>
							<dd>
								{data.corrected.by}, <Time value={data.corrected.at} show="datetime" zone="both" />
							</dd>
						</div>
					{/if}
					{#if sheet.scenarioName}
						<div>
							<dt>Scenario</dt>
							<dd>{sheet.scenarioName}{sheet.difficulty ? `, ${sheet.difficulty}` : ''}</dd>
						</div>
					{/if}
					{#if sheet.editionNumber !== null}
						<div>
							<dt>Edition</dt>
							<dd>{sheet.editionNumber}</dd>
						</div>
					{/if}
					{#if data.vatusa}
						<div>
							<dt>VATUSA</dt>
							<dd>
								{#if data.vatusa.state === 'deleted'}
									Record deleted
								{:else if data.vatusa.state === 'deleting'}
									Record not deleted yet; retried every 10 minutes{data.vatusa.message
										? `. VATUSA said: ${data.vatusa.message}`
										: ''}
								{:else if data.vatusa.state === 'none'}
									Nothing filed
								{:else if data.vatusa.state === 'filed'}
									Filed, record <span class="font-mono">{data.vatusa.recordId}</span>
								{:else if data.vatusa.state === 'test'}
									Test: not filed
								{:else if data.vatusa.state === 'too-long'}
									Too long for VATUSA
								{:else}
									Not filed yet
								{/if}
							</dd>
						</div>
					{/if}
				</DescriptionList>
			</Panel>
			{#if sheet.outline.length > 0}
				<Panel title="Lesson outline" level={2}>
					<div class="text-sm">{@render outline(sheet.outline)}</div>
				</Panel>
			{/if}
		</div>

		<div class="flex min-w-0 flex-col gap-6 md:order-1 md:col-span-2">
			{#if sheet.generalComments}
				<Panel title="General comments" level={2}>
					<p class="whitespace-pre-line">{sheet.generalComments}</p>
				</Panel>
			{/if}
			{#if low.length > 0}
				<Panel title="Below the minimum: {low.length}" level={2} flush>
					<ol class="divide-y divide-border">
						{#each low as line, i (i)}<li class="px-4 py-3">{@render row(line)}</li>{/each}
					</ol>
				</Panel>
			{/if}
			{#if unobserved.length > 0}
				<Alert level="info">
					{unobserved.length} required {unobserved.length === 1 ? 'task was' : 'tasks were'} not observed:
					{unobserved.map((line) => line.name).join(', ')}.
				</Alert>
			{/if}
			{#if sheet.lines.length > 0}
				<Panel title="Tasks" level={2} flush>
					<ol class="divide-y divide-border">
						{#each sheet.lines as line, i (i)}<li class="px-4 py-3">{@render row(line)}</li>{/each}
					</ol>
				</Panel>
			{/if}
		</div>
	</div>
</div>

<Modal bind:open={voiding} title="Void this gradesheet?">
	<form
		id={voidFormId}
		method="POST"
		action="?/void"
		novalidate
		class="flex flex-col gap-4"
		use:enhance={({ cancel }) => {
			refused = undefined;
			errors = {
				...(what ? {} : { what: 'Choose one.' }),
				...(why.trim() ? {} : { why: 'Say why.' })
			};
			if (errors.what || errors.why) return cancel();
			busy = true;
			return async ({ result, update }) => {
				busy = false;
				if (result.type === 'failure') {
					const failed = result.data as { error?: string; errors?: typeof errors } | undefined;
					refused = failed?.error;
					errors = failed?.errors ?? {};
					return;
				}
				if (result.type === 'success') voiding = false;
				await update({ reset: false });
			};
		}}
	>
		<input type="hidden" name="revision" value={data.revision ?? ''} />
		<p>
			{sheet.planCode} on <Time value={sheet.startedAt} show="date" /> stops counting,{data.onVatusa
				? ' the record on VATUSA is deleted,'
				: ''}
			and {data.student.name} and {data.teacher} are told.
		</p>
		<!-- What the void leaves met nowhere: said before the admin confirms; the void still goes through. -->
		{#if data.noLongerMet.length > 0}
			<Alert level="caution">
				{#each data.noLongerMet as line (`${line.id}:${line.task}`)}
					<p>
						Voiding this makes {line.planCode}, <Time value={line.startedAt} show="date" /> Incomplete:
						{line.task} will no longer be met.
					</p>
				{/each}
			</Alert>
		{/if}
		{#if refused}<Alert level="danger">{refused}</Alert>{/if}
		<Fieldset legend="What was wrong" required error={errors.what}>
			<Radio
				label="The lesson didn’t happen, or shouldn’t count"
				name="what"
				value="other"
				bind:group={what}
			/>
			<Radio label="Filed for the wrong student" name="what" value="student" bind:group={what} />
		</Fieldset>
		{#if what === 'student'}
			<Alert level="caution">{data.student.name} will no longer see it.</Alert>
		{/if}
		<Field label="Why" required error={errors.why}>
			{#snippet children(control)}
				<Textarea {...control} name="why" rows={3} bind:value={why} />
			{/snippet}
		</Field>
	</form>
	{#snippet actions()}
		<Button variant="secondary" onclick={() => (voiding = false)}>Cancel</Button>
		<Button variant="danger" type="submit" form={voidFormId} disabled={busy}>
			{busy ? 'Voiding…' : 'Void the gradesheet'}
		</Button>
	{/snippet}
</Modal>

<Modal bind:open={scaleOpen} title="Grading Scale" size="lg">
	<dl class="flex flex-col gap-3">
		{#each sheet.scale as point (point.position)}
			<div>
				<dt class="flex items-center gap-2 font-semibold text-foreground">
					{#if point.number !== null}<span class="font-mono">{point.number}</span>{/if}
					{point.label}
					{#if point.position === sheet.minimumPosition}<Badge size="sm">Minimum</Badge>{/if}
				</dt>
				<dd class="text-sm">{point.description}</dd>
			</div>
		{/each}
		<div>
			<dt class="flex items-center gap-2 font-semibold text-foreground">
				<span class="font-mono">N/O</span>Not observed
			</dt>
			<dd class="text-sm">The lesson gave no chance to grade it.</dd>
		</div>
	</dl>
</Modal>
