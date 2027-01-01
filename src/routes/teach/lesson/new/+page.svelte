<script lang="ts">
	import { untrack } from 'svelte';
	import { enhance } from '$app/forms';
	import {
		Alert,
		Badge,
		Breadcrumbs,
		Button,
		ChoiceCard,
		Field,
		Fieldset,
		Member,
		PageHeader,
		Radio,
		Select
	} from '@indy-center/centerline-svelte';
	import {
		LOCATION_LABELS,
		checkSetup,
		locationsOf,
		setupNote,
		startAction,
		type SetupProblems
	} from '$lib/lesson-setup';
	import type { LessonLocationCode } from '$lib/db/schema/lessons';
	import { studentLink } from '$lib/card-page';

	let { data, form } = $props();

	const next = $derived(data.plans.find((p) => p.id === data.next) ?? null);
	const firstPlan = untrack(() => data.next ?? data.plans.find((p) => !p.isExam)?.id ?? '');

	let planId = $state(firstPlan);
	const plan = $derived(data.plans.find((p) => p.id === planId) ?? null);
	const places = $derived(plan ? locationsOf(plan) : []);

	let location = $state<LessonLocationCode | ''>('');
	let scenarioId = $state('');
	let difficulty = $state('');
	choosePlan(firstPlan);

	const sweatbox = $derived(location === 'sweatbox' && (plan?.scenarios.length ?? 0) > 0);
	const scenario = $derived(plan?.scenarios.find((s) => s.id === scenarioId) ?? null);

	/** A new plan keeps where, if it is taught there; its scenario is chosen again. */
	function choosePlan(id: string) {
		planId = id;
		const chosen = data.plans.find((p) => p.id === id);
		const offered = chosen ? locationsOf(chosen) : [];
		if (!offered.includes(location as LessonLocationCode)) location = offered[0] ?? '';
		chooseLocation(location);
	}

	function chooseLocation(where: LessonLocationCode | '') {
		location = where;
		const scenarios = plan?.scenarios ?? [];
		chooseScenario(where === 'sweatbox' && scenarios.length === 1 ? scenarios[0].id : '');
	}

	/** A scenario whose events have one difficulty takes it without asking. */
	function chooseScenario(id: string) {
		scenarioId = id;
		const levels = plan?.scenarios.find((s) => s.id === id)?.difficulties ?? [];
		difficulty = levels.length === 1 ? levels[0] : '';
	}

	const note = $derived(
		plan
			? setupNote(
					plan,
					{ next, status: data.student.status, repeat: data.repeats[plan.id] ?? null },
					data.plans
				)
			: null
	);

	/** The planned time as h:mm. */
	const hm = (minutes: number) =>
		`${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}`;
	const hint = $derived(
		[
			plan?.time != null ? `Planned ${hm(plan.time)}.` : null,
			plan?.minimum != null ? `Minimum grade ${plan.minimum}.` : null
		]
			.filter(Boolean)
			.join(' ') || undefined
	);

	const cap = (s: string) => s[0].toUpperCase() + s.slice(1);

	/** Problems found here before sending, or the server's. */
	let checked = $state<SetupProblems | null>(null);
	const problems = $derived<SetupProblems>(checked ?? form?.problems ?? {});
	let sending = $state(false);
</script>

<svelte:head>
	<title>Teach a lesson | Training | Indy Center</title>
</svelte:head>

<div class="mx-auto max-w-3xl px-4 py-8">
	<Breadcrumbs
		items={[
			{ href: '/teach', label: 'Teach' },
			{ href: `/teach/lesson/new?student=${data.student.cid}`, label: data.student.name }
		]}
		class="mb-4"
	/>
	<PageHeader title="Teach a lesson" class="mb-2" />
	<div class="mb-6 flex flex-wrap items-center gap-2">
		<Member
			name={data.student.name}
			cid={data.student.cid}
			href={studentLink(data.student.cid, data.student.key)}
		/>
		<Badge size="sm">{data.student.course}</Badge>
	</div>

	{#if data.unreadable}
		<Alert level="danger">{data.unreadable}</Alert>
	{:else}
		<form
			method="POST"
			action={startAction(data.student.cid)}
			novalidate
			class="flex flex-col gap-6"
			use:enhance={({ formData, cancel }) => {
				const result = checkSetup(formData, data.plans);
				if (!result.ok) {
					checked = result.problems;
					cancel();
					return;
				}
				checked = null;
				sending = true;
				return async ({ update }) => {
					await update({ reset: false });
					sending = false;
				};
			}}
		>
			{#if data.covering}
				<Alert level="caution">
					You are covering: this is {data.covering.name}’s student. They will be told when you file.
				</Alert>
			{/if}
			{#if form?.error}
				<Alert level="danger">{form.error}</Alert>
			{/if}

			<div>
				<Field label="Lesson" {hint} error={problems.plan}>
					{#snippet children(control)}
						<Select
							{...control}
							name="plan"
							value={planId}
							onchange={(e) => choosePlan(e.currentTarget.value)}
						>
							{#each data.plans as p (p.id)}
								<option value={p.id} disabled={p.isExam}>
									{p.code}
									{p.title}{p.id === data.next ? ' (next)' : ''}{p.isExam
										? ' (exam, on VATUSA)'
										: ''}
								</option>
							{/each}
						</Select>
					{/snippet}
				</Field>
				{#if note}<Alert level="caution" class="mt-3">{note}</Alert>{/if}
			</div>

			{#if places.length > 1}
				<Fieldset legend="Where" inline error={problems.location}>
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
			{:else if places.length === 1}
				<input type="hidden" name="location" value={places[0]} />
			{/if}

			{#if sweatbox && plan}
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

			<div>
				<Button type="submit" size="lg" busy={sending}>Start the lesson</Button>
			</div>
		</form>
	{/if}
</div>
