<script lang="ts">
	import {
		Alert,
		Badge,
		Chip,
		Credential,
		DescriptionList,
		Icon,
		Member,
		PageHeader,
		Panel,
		Rating,
		Table,
		Text,
		Th,
		Time
	} from '@indy-center/centerline-svelte';
	import { mdiAccountGroup, mdiHistory } from '@mdi/js';
	import { CREDENTIAL_KIND_HEADINGS, QUALIFICATION_LEVEL_LABELS } from '$lib/teachers';
	import {
		LEVEL_LEGEND,
		initialsChip,
		levelBadge,
		levelsHeld,
		roleWords,
		slotsPill
	} from '$lib/teacher-roster';

	let { data } = $props();

	type Teacher = (typeof data.current)[number];

	type Column = (typeof data.credentials)[number];
	const credentialByCode = $derived(
		new Map<string, Column>(data.credentials.map((c) => [c.code, c]))
	);

	/** A rule down the table where the endorsements begin. */
	function edge(index: number) {
		const credential = data.credentials[index];
		return credential.kind === 'endorsement' && data.credentials[index - 1]?.kind !== 'endorsement'
			? 'border-l border-border'
			: '';
	}
</script>

<svelte:head>
	<title>Teachers | Training | Indy Center</title>
</svelte:head>

{#snippet level(teacher: Teacher, code: string)}
	{@const badge = levelBadge(teacher.levels[code])}
	{#if badge.variant}
		<Badge size="sm" variant={badge.variant}
			><span aria-hidden="true">{badge.short}</span><span class="sr-only">{badge.label}</span
			></Badge
		>
	{:else}
		<span class="text-muted-foreground"
			><span aria-hidden="true">{badge.short}</span><span class="sr-only">{badge.label}</span></span
		>
	{/if}
{/snippet}
{#snippet facts(teacher: Teacher)}
	<span class="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
		{#if teacher.rating !== null}<Rating rating={teacher.rating} />{:else}<span
				class="text-muted-foreground">&mdash;</span
			>{/if}
		<span>{roleWords(teacher.roles)}</span>
	</span>
{/snippet}
<!-- Their initials in front of their name, one width so the names line up. -->
{#snippet who(teacher: Teacher)}
	{@const chip = initialsChip(teacher.initials)}
	<span class="flex items-center gap-2 whitespace-nowrap">
		<Chip class="w-9 justify-center">
			{#if teacher.initials}{chip.shown}<span class="sr-only">{chip.hidden}</span>{:else}<span
					aria-hidden="true">{chip.shown}</span
				><span class="sr-only">{chip.hidden}</span>{/if}
		</Chip>
		<Member name={teacher.name} href="/teachers/{teacher.cid}" />
	</span>
{/snippet}
<!-- On LOA the pill says so in place of the count. -->
{#snippet load(teacher: Teacher)}
	{@const pill = slotsPill(teacher.slots, teacher.status)}
	<Badge size="sm" pill variant={pill.variant} class="whitespace-nowrap"
		>{pill.text}{#if pill.words}<span class="sr-only">, {pill.words}</span>{/if}</Badge
	>
{/snippet}
{#snippet availability(teacher: Teacher)}
	{teacher.availability ?? 'Not set.'}
{/snippet}

<div class="mx-auto w-full max-w-7xl px-4 pt-8 pb-16">
	<PageHeader title="Teachers" class="mb-6" />

	{#if data.initialsUnread}
		<Alert level="caution" class="mb-6">
			Initials couldn’t be read from identity just now, so none show. Reload the page in a moment.
		</Alert>
	{/if}

	<Panel title="Teacher roster" level={2}>
		{#snippet icon()}<Icon path={mdiAccountGroup} />{/snippet}
		<!-- What each level's short form means, so the grid isn't read by colour. -->
		<dl class="mb-4 hidden flex-wrap items-center gap-x-4 gap-y-2 text-sm md:flex">
			{#each LEVEL_LEGEND as badge (badge.short)}
				<div class="flex items-center gap-2">
					<dt><Badge size="sm" variant={badge.variant ?? 'gray'}>{badge.short}</Badge></dt>
					<dd>{badge.label}</dd>
				</div>
			{/each}
			<div class="flex items-center gap-2">
				<dt class="text-muted-foreground">–</dt>
				<dd>{QUALIFICATION_LEVEL_LABELS.none}</dd>
			</div>
		</dl>

		<div class="hidden md:block">
			<!-- Below about 960 the table scrolls in its own region. `relative` keeps the
			     visually hidden words inside that region: positioned against the page,
			     they would widen it. -->
			<Table hideCaption class="relative">
				{#snippet caption()}Teacher roster{/snippet}
				<thead>
					<!-- Teacher and Students / Slots head both rows; the credentials are grouped above their codes. -->
					<tr>
						<Th scope="col" rowspan={2} class="align-bottom">Teacher</Th>
						<Th scope="col" rowspan={2} class="text-center align-bottom whitespace-nowrap"
							>Students / Slots</Th
						>
						{#each CREDENTIAL_KIND_HEADINGS as heading (heading.kind)}
							{@const count = data.credentials.filter((c) => c.kind === heading.kind).length}
							{#if count > 0}
								<Th
									scope="colgroup"
									colspan={count}
									class="text-center {heading.kind === 'endorsement'
										? 'border-l border-border'
										: ''}">{heading.title}</Th
								>
							{/if}
						{/each}
					</tr>
					<tr>
						{#each data.credentials as credential, index (credential.code)}
							<Th scope="col" class="text-center font-mono whitespace-nowrap {edge(index)}"
								>{credential.code}</Th
							>
						{/each}
					</tr>
				</thead>
				<tbody>
					{#each data.current as teacher (teacher.cid)}
						<tr>
							<Th scope="row">
								<span class="flex flex-col gap-1 whitespace-nowrap"
									>{@render who(teacher)}{@render facts(teacher)}</span
								>
							</Th>
							<td class="text-center whitespace-nowrap">{@render load(teacher)}</td>
							{#each data.credentials as credential (credential.code)}
								<td class="text-center">{@render level(teacher, credential.code)}</td>
							{/each}
						</tr>
						<!-- When they can teach, in their own words, for whoever is pairing students. -->
						<tr data-continues>
							<td colspan={2 + data.credentials.length}>
								<span class="block max-w-3xl whitespace-pre-line"
									><span class="font-medium text-foreground">Availability:</span>
									{@render availability(teacher)}</span
								>
							</td>
						</tr>
					{/each}
				</tbody>
			</Table>
		</div>

		<ul class="-mx-4 -my-4 divide-y divide-border md:hidden">
			{#each data.current as teacher (teacher.cid)}
				<li class="flex flex-col gap-2 px-4 py-4">
					{@render who(teacher)}
					{@render facts(teacher)}
					<DescriptionList>
						<div>
							<dt>Students / Slots</dt>
							<dd>{@render load(teacher)}</dd>
						</div>
						<div>
							<dt>Availability</dt>
							<dd class="whitespace-pre-line">{@render availability(teacher)}</dd>
						</div>
						{#each levelsHeld(teacher.levels) as held (held.level)}
							<div>
								<dt>{held.label}</dt>
								<dd>
									<span class="flex flex-wrap gap-1">
										{#each held.codes as code (code)}
											{@const credential = credentialByCode.get(code)}
											<Credential {code} name={credential?.name} kind={credential?.kind} />
										{/each}
									</span>
								</dd>
							</div>
						{:else}
							<div>
								<dt>Qualifications</dt>
								<dd>None yet</dd>
							</div>
						{/each}
					</DescriptionList>
				</li>
			{/each}
		</ul>
	</Panel>

	{#if data.former.length > 0}
		<Panel title="Former teachers" level={2} flush class="mt-6">
			{#snippet icon()}<Icon path={mdiHistory} />{/snippet}
			<ul class="divide-y divide-border">
				{#each data.former as teacher (teacher.cid)}
					<li class="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-4 py-3">
						<Member name={teacher.name} cid={teacher.cid} href="/teachers/{teacher.cid}" />
						{#if teacher.removedAt}
							<Text size="small" class="text-muted-foreground"
								>Left <Time value={teacher.removedAt} show="date" /></Text
							>
						{/if}
					</li>
				{/each}
			</ul>
		</Panel>
	{/if}
</div>
