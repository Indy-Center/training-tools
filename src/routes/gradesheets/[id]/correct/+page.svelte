<script lang="ts">
	import { untrack } from 'svelte';
	import { enhance } from '$app/forms';
	import {
		Alert,
		Breadcrumbs,
		Button,
		ChoiceCard,
		Combobox,
		DateTimeInput,
		Field,
		Fieldset,
		Input,
		Link,
		PageHeader,
		Panel,
		Radio,
		Textarea,
		Time
	} from '@indy-center/centerline-svelte';
	import { REASONS, REASON_LABELS, isBelowMinimum, type Grades } from '$lib/grading';
	import {
		CLASSROOM_REFUSED,
		PLACE_UNREADABLE,
		checkCorrection,
		gradesFromForm
	} from '$lib/gradesheet-correction';
	import { shownLines } from '$lib/db/schema/gradesheets';
	import type { LessonLocationCode } from '$lib/db/schema/lessons';
	import { LOCATION_LABELS, locationsOf } from '$lib/lesson-setup';
	import { noLongerMet } from '$lib/no-longer-met';
	import { passChange } from '$lib/passing';
	import type { ToFix } from '$lib/lesson-finish';
	import { RESULT_LABELS, RESULT_WORDS } from '$lib/lesson-result';

	let { data, form } = $props();

	const sheet = $derived(data.sheet);
	const gradesheetHref = $derived(`/gradesheets/${sheet.id}`);

	// Each task's mark as its radio's value: a place on the scale, or `no`.
	const text = (mark: unknown) =>
		mark === 'not-observed' ? 'no' : String((mark as { position: number }).position);
	let marks = $state<Record<string, string>>(
		untrack(() => Object.fromEntries(shownLines(sheet.lines).map((l) => [l.taskId, text(l.mark)])))
	);
	let reasons = $state<Record<string, string>>(untrack(() => ({ ...data.grades.reasons })));
	let comments = $state<Record<string, string>>(untrack(() => ({ ...data.grades.comments })));
	let start = $state<string | undefined>(untrack(() => sheet.startedAt.toISOString()));
	let duration = $state(untrack(() => sheet.duration));
	let position = $state<string | null>(untrack(() => sheet.position));
	let generalComments = $state(untrack(() => sheet.generalComments));

	// Where it was taught, as setup asks it of a new lesson.
	const plan = $derived(data.places.plan);
	const places = $derived(locationsOf(plan));
	let location = $state<LessonLocationCode>(untrack(() => sheet.location));
	let scenarioId = $state(untrack(() => data.places.scenario));
	let difficulty = $state<string>(untrack(() => sheet.difficulty ?? ''));
	const sweatbox = $derived(location === 'sweatbox' && plan.scenarios.length > 0);
	const scenario = $derived(plan.scenarios.find((s) => s.id === scenarioId) ?? null);
	const cap = (s: string) => s[0].toUpperCase() + s.slice(1);

	/** Back where it was, it has the scenario it had; elsewhere the scenario is chosen again. */
	function chooseLocation(where: LessonLocationCode) {
		location = where;
		if (where !== 'sweatbox') chooseScenario('');
		else if (where === sheet.location) chooseScenario(data.places.scenario);
		else chooseScenario(plan.scenarios.length === 1 ? plan.scenarios[0].id : '');
	}

	/** The scenario it had keeps its difficulty; another's is chosen. */
	function chooseScenario(id: string) {
		scenarioId = id;
		difficulty =
			location === sheet.location && id === data.places.scenario ? (sheet.difficulty ?? '') : '';
	}

	/** What the form holds, read as the action reads it. */
	const grades = $derived.by((): Grades => {
		const body = new FormData();
		for (const [id, mark] of Object.entries(marks)) body.set(`mark-${id}`, mark);
		for (const [id, reason] of Object.entries(reasons)) body.set(`reason-${id}`, reason);
		for (const [id, comment] of Object.entries(comments)) body.set(`comment-${id}`, comment);
		return gradesFromForm(sheet, body);
	});

	const check = $derived(
		checkCorrection({
			sheet,
			others: data.filed,
			passes: data.passes,
			grades,
			fields: {
				start: start ?? '',
				duration,
				position: position ?? '',
				generalComments
			},
			place: { plan, location, scenario: scenarioId, difficulty },
			positions: data.positions,
			now: new Date()
		})
	);

	// What the request has passed before the correction and after it.
	const passChanged = $derived(passChange(data.filed, check.lesson, data.passes));
	// Each later lesson the correction would make Incomplete, and the task it would leave met nowhere.
	const unmet = $derived(
		noLongerMet(data.filed, { corrected: check.lesson }, data.passes, data.names)
	);

	const toFix = $derived<ToFix[]>(check.toFix);
	const shown = 12;
	const hrefOf = (item: ToFix) =>
		item.taskId
			? `#task-${item.taskId}`
			: item.field === 'position'
				? '#position'
				: item.field === 'duration'
					? '#duration'
					: '#general-comments';
	const items = (n: number) => `${n} outstanding ${n === 1 ? 'item' : 'items'}`;

	let pressed = $state(false);
	let saving = $state(false);
	const problems = $derived(pressed ? check.problems : (form?.problems ?? {}));
</script>

<svelte:head>
	<title>Correct {sheet.planCode}, {data.student.name} | Training | Indy Center</title>
</svelte:head>

<div class="mx-auto max-w-3xl px-4 py-8">
	<!-- Breadcrumbs can't show a crumb as plain text: one the viewer may not open is left out. -->
	<Breadcrumbs
		items={data.crumbs.flatMap(({ href, label }) => (href === null ? [] : [{ href, label }]))}
		class="mb-4"
	/>
	<PageHeader title="Correct {sheet.planCode}" class="mb-6">
		It can’t be moved to another student or lesson plan: void it and file again.
	</PageHeader>

	<!-- `novalidate`: an empty field is said in To fix and by its own line, not by the browser's bubble. -->
	<form
		method="POST"
		action="?/save"
		novalidate
		class="flex flex-col gap-6"
		use:enhance={({ cancel }) => {
			pressed = true;
			if (!check.ok) {
				cancel();
				scrollTo(0, 0);
				return;
			}
			saving = true;
			return async ({ update }) => {
				scrollTo(0, 0);
				await update({ reset: false });
				saving = false;
			};
		}}
	>
		<input type="hidden" name="revision" value={sheet.revision} />

		{#if form?.error}
			<Alert level="danger">{form.error}</Alert>
		{/if}

		{#if toFix.length > 0}
			<Alert level="danger" title="{toFix.length} to fix before saving">
				<ul class="mt-2 flex flex-col gap-1">
					{#each toFix.slice(0, shown) as item (`${item.taskId ?? item.field}:${item.message}`)}
						<li><Link href={hrefOf(item)}>{item.label}</Link> {item.message}</li>
					{/each}
				</ul>
				{#if toFix.length > shown}<p class="mt-1">and {toFix.length - shown} more</p>{/if}
			</Alert>
		{/if}

		{#if data.places.unreadable}
			<Alert level="info">{PLACE_UNREADABLE}</Alert>
		{/if}
		{#if places.length > 1}
			<Fieldset
				legend="Where"
				inline
				hint={sheet.location === 'classroom' ? undefined : CLASSROOM_REFUSED}
				error={problems.location}
			>
				{#each places as place (place)}
					<Radio
						label={LOCATION_LABELS[place]}
						name="location"
						value={place}
						group={location}
						onchange={() => chooseLocation(place)}
					/>
				{/each}
			</Fieldset>
		{:else}
			<input type="hidden" name="location" value={location} />
		{/if}

		{#if sweatbox}
			<Fieldset legend="Scenario" required error={problems.scenario}>
				<div class="grid gap-3 sm:grid-cols-2">
					{#each plan.scenarios as s (s.id)}
						<ChoiceCard
							type="radio"
							label={s.name}
							name="scenario"
							value={s.id}
							group={scenarioId}
							onchange={() => chooseScenario(s.id)}
							class="not-last:mb-0!"
						>
							{s.description}
						</ChoiceCard>
					{/each}
				</div>
			</Fieldset>
			{#if scenario && scenario.difficulties.length > 1}
				<Fieldset legend="Difficulty" inline required error={problems.difficulty}>
					{#each scenario.difficulties as level (level)}
						<Radio label={cap(level)} name="difficulty" value={level} bind:group={difficulty} />
					{/each}
				</Fieldset>
			{/if}
		{/if}

		<!-- overflow-visible: Centerline's Combobox draws its list inside the panel, which clips it. Drop
		     this when Centerline draws the list in the top layer. -->
		<Panel title="Time and position" level={2} class="overflow-visible!">
			<div class="flex flex-col gap-4">
				<Field label="Start" required error={problems.start}>
					{#snippet children(control)}
						<DateTimeInput {...control} name="start" bind:value={start} />
					{/snippet}
				</Field>
				<Field
					label="Duration"
					id="duration"
					required
					hint="Hours and minutes, such as 1:30."
					error={problems.duration}
				>
					{#snippet children(control)}
						<Input {...control} name="duration" class="max-w-32" bind:value={duration} />
					{/snippet}
				</Field>
				{#if check.warning}
					<Alert level="caution">{check.warning}</Alert>
				{/if}
				<Field label="Position" id="position" required>
					{#snippet children(control)}
						<Combobox
							{...control}
							name="position"
							options={data.positions}
							bind:value={position}
							class="max-w-64"
						/>
					{/snippet}
				</Field>
			</div>
		</Panel>

		<Panel title="Tasks" level={2} flush>
			<ol class="divide-y divide-border">
				{#each shownLines(sheet.lines) as line (line.taskId)}
					{@const mark = grades.marks[line.taskId]}
					{@const below = isBelowMinimum(mark, sheet.minimum?.position ?? null)}
					<li id="task-{line.taskId}" class="flex flex-col gap-3 px-4 py-3">
						<span class="font-semibold text-foreground"
							><span class="font-mono text-sm font-normal text-muted-foreground">{line.number}</span
							>
							{line.name}{line.required ? '' : ' (optional)'}</span
						>
						<Fieldset legend="Grade" inline aria-label="Grade, {line.name}">
							{#each sheet.scale as point (point.position)}
								<Radio
									label={point.number !== null ? `${point.number} ${point.label}` : point.label}
									name="mark-{line.taskId}"
									value={String(point.position)}
									bind:group={marks[line.taskId]}
								/>
							{/each}
							<Radio
								label="N/O"
								name="mark-{line.taskId}"
								value="no"
								bind:group={marks[line.taskId]}
							/>
						</Fieldset>
						{#if below}
							<Fieldset legend="Reason" required inline aria-label="Reason (required), {line.name}">
								{#each REASONS as reason (reason)}
									<Radio
										label={REASON_LABELS[reason]}
										name="reason-{line.taskId}"
										value={reason}
										bind:group={reasons[line.taskId]}
									/>
								{/each}
							</Fieldset>
						{/if}
						{#if below || comments[line.taskId]}
							<Field label="Comment" required={below}>
								{#snippet children(control)}
									<Textarea
										{...control}
										name="comment-{line.taskId}"
										rows={2}
										bind:value={
											() => comments[line.taskId] ?? '', (v) => (comments[line.taskId] = v)
										}
									/>
								{/snippet}
							</Field>
						{/if}
					</li>
				{/each}
			</ol>
		</Panel>

		<Field label="General comments" id="general-comments">
			{#snippet children(control)}
				<Textarea {...control} name="generalComments" rows={4} bind:value={generalComments} />
			{/snippet}
		</Field>

		<div class="flex flex-col gap-3">
			{#if check.result === 'passed'}
				<Alert level="success" title={RESULT_LABELS.passed}>
					Every required task has reached the minimum.
				</Alert>
			{:else if check.result === 'not-passed' || check.result === 'incomplete'}
				<Alert level="caution" title={RESULT_LABELS[check.result]}>
					{items(check.outstanding)}: below the minimum, or not observed.
				</Alert>
			{:else}
				<Alert level="info" title={RESULT_LABELS.neutral}>
					{sheet.planCode} was passed in an earlier lesson, and that stands. This lesson leaves {items(
						check.outstanding
					)}.
				</Alert>
			{/if}
			{#if check.result !== sheet.result}
				<Alert level="info">This changes the result: it was {RESULT_WORDS[sheet.result]}.</Alert>
			{/if}
			{#if passChanged === 'lost'}
				<Alert level="caution">
					Only this lesson passed {sheet.planCode}, so {data.student.name} no longer has it passed.
				</Alert>
			{:else if passChanged === 'gained'}
				<Alert level="info">{data.student.name} will have {sheet.planCode} passed.</Alert>
			{/if}
			{#if unmet.length > 0}
				<Alert level="caution">
					{#each unmet as line (`${line.id}:${line.task}`)}
						<p>
							Correcting this makes {line.planCode}, <Time value={line.startedAt} show="date" />
							Incomplete: {line.task} will no longer be met.
						</p>
					{/each}
				</Alert>
			{/if}
			<p class="text-sm text-muted-foreground">
				{data.student.name}’s next lesson doesn’t change here.
			</p>
		</div>

		<div class="flex flex-wrap gap-3">
			<Button type="submit" busy={saving}>Save the correction</Button>
			<Button variant="secondary" href={gradesheetHref}>Cancel</Button>
		</div>
	</form>
</div>
