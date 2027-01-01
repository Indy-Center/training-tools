<script lang="ts">
	import { onMount, tick, untrack } from 'svelte';
	import { enhance } from '$app/forms';
	import { invalidateAll } from '$app/navigation';
	import {
		Alert,
		Breadcrumbs,
		Button,
		Combobox,
		ConfirmDialog,
		DateTimeInput,
		Field,
		Input,
		Link,
		PageHeader,
		Panel,
		Select,
		Textarea,
		Time
	} from '@indy-center/centerline-svelte';
	import { taskRowId } from '$lib/lesson-draft';
	import {
		EARLIER_START_CHANGES,
		EARLIER_START_CONFIRM,
		EARLIER_START_QUESTION,
		becomes,
		changesKey,
		checkFinish,
		nextOptions,
		onlyTheirTeacher,
		type FinishFields,
		type ToFix
	} from '$lib/lesson-finish';
	import { RESULT_LABELS } from '$lib/lesson-result';

	let { data, form } = $props();

	const lessonHref = $derived(`/teach/lesson/${data.draft.id}`);
	// What the browser keeps of Finish's fields, so a trip back to the lesson to fix a task loses none.
	const copyKey = untrack(() => `lesson-finish:${data.draft.id}`);
	const draftCopyKey = untrack(() => `lesson-draft:${data.draft.id}`);

	/** The next lesson plan chosen; null until the teacher chooses, which follows the one offered. */
	let chosenNext = $state<string | null>(null);
	let start = $state<string | undefined>(untrack(() => data.draft.startedAt.toISOString()));
	let duration = $state(untrack(() => data.duration));
	// Offered by where the lesson was taught; what the browser kept takes its place.
	let position = $state<string | null>(untrack(() => data.position));
	let generalComments = $state('');
	let restored = $state(false);

	onMount(() => {
		try {
			const copy = JSON.parse(localStorage.getItem(copyKey) ?? 'null') as Partial<
				Omit<FinishFields, 'next'> & { next: string | null }
			> | null;
			if (copy && typeof copy === 'object') {
				if (typeof copy.next === 'string') chosenNext = copy.next;
				if (typeof copy.start === 'string') start = copy.start;
				if (typeof copy.duration === 'string') duration = copy.duration;
				if (typeof copy.position === 'string' && data.positions.includes(copy.position)) {
					position = copy.position;
				}
				if (typeof copy.generalComments === 'string') generalComments = copy.generalComments;
			}
		} catch {
			// No copy to read.
		}
		restored = true;
	});

	$effect(() => {
		const copy = { next: chosenNext, start, duration, position, generalComments };
		if (!restored) return;
		try {
			localStorage.setItem(copyKey, JSON.stringify(copy));
		} catch {
			// Private mode or full: the form still has them.
		}
	});

	const checked = (next: string) =>
		checkFinish({
			draftId: data.draft.id,
			draftStartedAt: data.draft.startedAt,
			plan: data.plan,
			minimumPosition: data.minimumPosition,
			grades: data.grades,
			filed: data.filed,
			stored: data.stored,
			passes: data.passes,
			plans: data.plans,
			settled: data.settled,
			positions: data.positions,
			endings: data.endings,
			fields: {
				next,
				start: start ?? '',
				duration,
				position: position ?? '',
				generalComments
			},
			now: new Date()
		});
	// The plan offered first follows the result, which follows Start.
	const preset = $derived(checked('').preset);
	const next = $derived(chosenNext ?? preset ?? '');
	const check = $derived(checked(next));

	const toFix = $derived<ToFix[]>(check.toFix);
	const shown = 12;
	const hrefOf = (item: ToFix) =>
		item.taskId
			? `${lessonHref}#${taskRowId(item.taskId)}`
			: item.field === 'position'
				? '#position'
				: item.field === 'duration'
					? '#duration'
					: '#general-comments';

	let pressed = $state(false);
	let filing = $state(false);
	const problems = $derived(pressed ? check.problems : (form?.problems ?? {}));

	// A start typed in before a lesson already filed, changing its result: File asks first.
	let fileForm = $state<HTMLFormElement>();
	let asking = $state(false);
	let answer: ((sure: boolean) => void) | undefined;
	const ask = () =>
		new Promise<boolean>((resolve) => {
			answer = resolve;
			asking = true;
		});
	/** Whether File has already been sent again for a refusal that asked for the confirmation. */
	let askedAgain = false;

	const nextChoices = $derived(nextOptions(data.plans, check.endings));
	const items = (n: number) => `${n} outstanding ${n === 1 ? 'item' : 'items'}`;
</script>

<svelte:head>
	<title>Finish {data.plan.code}, {data.student.name} | Training | Indy Center</title>
</svelte:head>

{#snippet startChanges()}
	<p>{EARLIER_START_CHANGES}</p>
	<ul class="mt-2 flex flex-col gap-1">
		{#each check.changes as change (change.id)}
			<li>
				{change.planCode}, <Time value={change.startedAt} show="date" />: {becomes(change)}
			</li>
		{/each}
	</ul>
{/snippet}

<div class="mx-auto max-w-3xl px-4 py-8">
	<Breadcrumbs
		items={[
			{ href: '/teach', label: 'Teach' },
			{ href: lessonHref, label: `${data.plan.code}, ${data.student.name}` },
			{ href: `${lessonHref}/finish`, label: 'Finish' }
		]}
		class="mb-4"
	/>
	<PageHeader title="Finish {data.plan.code}" class="mb-6" />

	<!-- `novalidate`: an empty field is said in To fix and by its own line, not by the browser's bubble. -->
	<form
		method="POST"
		action="?/file"
		novalidate
		class="flex flex-col gap-6"
		bind:this={fileForm}
		use:enhance={async ({ cancel, formData }) => {
			pressed = true;
			if (!check.ok) {
				cancel();
				scrollTo(0, 0);
				return;
			}
			// What the teacher is shown is what they confirm: File refuses any other change.
			const confirmed = changesKey(check.changes);
			if (confirmed !== '' && !(await ask())) {
				cancel();
				return;
			}
			formData.set('confirmed', confirmed);
			filing = true;
			return async ({ result, update }) => {
				// Another lesson was filed since Finish opened: read them again and ask.
				if (result.type === 'failure' && result.data?.confirm && !askedAgain) {
					askedAgain = true;
					await invalidateAll();
					await tick();
					filing = false;
					fileForm?.requestSubmit();
					return;
				}
				askedAgain = false;
				if (result.type === 'redirect') {
					try {
						localStorage.removeItem(copyKey);
						localStorage.removeItem(draftCopyKey);
					} catch {
						// Nothing to clear.
					}
				} else {
					scrollTo(0, 0);
				}
				await update({ reset: false });
				filing = false;
			};
		}}
	>
		<input type="hidden" name="revision" value={data.draft.revision} />
		<input type="hidden" name="status" value={data.status} />

		{#if form?.error}
			<Alert level="danger">{form.error}</Alert>
		{/if}

		{#if toFix.length > 0}
			<Alert level="danger" title="{toFix.length} to fix before filing">
				<ul class="mt-2 flex flex-col gap-1">
					{#each toFix.slice(0, shown) as item (`${item.taskId ?? item.field}:${item.message}`)}
						<li><Link href={hrefOf(item)}>{item.label}</Link> {item.message}</li>
					{/each}
				</ul>
				{#if toFix.length > shown}<p class="mt-1">and {toFix.length - shown} more</p>{/if}
			</Alert>
		{/if}

		<Panel title="Result" level={2}>
			<div class="flex flex-col gap-4">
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
						{data.plan.code} was passed in an earlier lesson, and that stands. This lesson leaves {items(
							check.outstanding
						)}: below the minimum, or not observed.
					</Alert>
				{/if}
				<Field
					label="Next"
					hint="{data.student.name} sees this and can prepare.{!check.planPassed &&
					next !== data.plan.id
						? ` ${data.plan.code} stays outstanding: the course can’t end until it is passed.`
						: ''}"
					error={problems.next}
				>
					{#snippet children(control)}
						<Select
							{...control}
							name="next"
							value={next}
							onchange={(event) => (chosenNext = event.currentTarget.value)}
						>
							{#if preset === null}<option value="">No next lesson</option>{/if}
							{#each nextChoices as choice (choice.value)}
								<option value={choice.value}>{choice.label}</option>
							{/each}
						</Select>
					{/snippet}
				</Field>
				{#if check.allPassed && data.endings.length === 0 && data.assignedTeacher}
					<Alert level="info">{onlyTheirTeacher(data.assignedTeacher, data.courseEndings)}</Alert>
				{/if}
			</div>
		</Panel>

		<!-- overflow-visible: Centerline's Combobox draws its list inside the panel, which clips it. Drop
		     this when Centerline draws the list in the top layer. -->
		<Panel title="Time and position" level={2} class="overflow-visible!">
			<div class="flex flex-col gap-4">
				<Field
					label="Start"
					required
					hint="From when you started the lesson here. Change it if you taught at another time."
					error={problems.start}
				>
					{#snippet children(control)}
						<DateTimeInput {...control} name="start" bind:value={start} />
					{/snippet}
				</Field>
				{#if check.changes.length > 0}
					<Alert level="caution">{@render startChanges()}</Alert>
				{/if}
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

		<Field label="General comments" id="general-comments">
			{#snippet children(control)}
				<Textarea {...control} name="generalComments" rows={4} bind:value={generalComments} />
			{/snippet}
		</Field>

		<div class="flex flex-wrap gap-3">
			<Button type="submit" busy={filing}>File the gradesheet</Button>
			<Button variant="secondary" href={lessonHref}>Back to the lesson</Button>
		</div>
	</form>

	<ConfirmDialog
		bind:open={asking}
		title={EARLIER_START_QUESTION}
		confirmLabel={EARLIER_START_CONFIRM}
		onconfirm={() => answer?.(true)}
		oncancel={() => answer?.(false)}
	>
		{@render startChanges()}
	</ConfirmDialog>
</div>
