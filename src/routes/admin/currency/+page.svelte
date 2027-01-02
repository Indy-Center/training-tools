<script lang="ts">
	import { enhance } from '$app/forms';
	import { goto } from '$app/navigation';
	import { SvelteSet } from 'svelte/reactivity';
	import {
		Alert,
		Badge,
		Button,
		ConfirmDialog,
		Credential,
		EmptyState,
		Field,
		FilterChip,
		Input,
		Member,
		PageHeader,
		Panel,
		Select,
		Table,
		Text,
		Textarea,
		Th,
		Time,
		confirmAction,
		toast
	} from '@indy-center/centerline-svelte';
	import { formatHours, REQUIRED_HOURS, type Standing } from '$lib/currency';

	let { data, form } = $props();

	type Row = (typeof data.rows)[number];
	type Status = Standing['status'];

	const STATUSES: { status: Status; label: string }[] = [
		{ status: 'not-current', label: 'Not current' },
		{ status: 'unknown', label: 'Not read yet' },
		{ status: 'exempt', label: 'Exempt' },
		{ status: 'current', label: 'Current' }
	];
	const BADGE = {
		current: 'green',
		'not-current': 'red',
		exempt: 'gray',
		unknown: 'yellow'
	} as const;

	/** The report opens on who needs a look; the rest are a press away. */
	let showing = $state<Record<Status, boolean>>({
		'not-current': true,
		unknown: true,
		exempt: false,
		current: false
	});
	const counts = $derived(
		Object.fromEntries(
			STATUSES.map(({ status }) => [
				status,
				data.rows.filter((row) => row.standing.status === status).length
			])
		) as Record<Status, number>
	);
	const shown = $derived(data.rows.filter((row) => showing[row.standing.status]));

	/** Ticked rows, by CID. Only those also shown are acted on. */
	const picked = new SvelteSet<string>();
	const chosen = $derived(shown.filter((row) => picked.has(row.cid)));
	const allPicked = $derived(shown.length > 0 && chosen.length === shown.length);
	const emails = $derived(chosen.flatMap((row) => (row.email ? [row.email] : [])));

	function pickAll(on: boolean) {
		for (const row of shown) {
			if (on) picked.add(row.cid);
			else picked.delete(row.cid);
		}
	}

	async function copy(text: string, what: string) {
		try {
			await navigator.clipboard.writeText(text);
			toast('success', `Copied ${what}.`);
		} catch {
			toast('danger', "Couldn't copy. Select the text in the table instead.");
		}
	}

	/** The quarter's last day, as a member reads it: `March 31, 2027`. */
	const lastDay = $derived(
		new Date(data.quarter.end.getTime() - 1).toLocaleDateString('en-US', {
			timeZone: 'UTC',
			month: 'long',
			day: 'numeric',
			year: 'numeric'
		})
	);
	const requirement = `${REQUIRED_HOURS.home} hours for home controllers and ${REQUIRED_HOURS.visit} hour for visiting controllers, on any Indy Center position`;
	const suggested = $derived(
		data.underWay
			? `You haven't yet met Indy Center's activity requirement for ${data.quarter.label}: ${requirement}. The quarter ends on ${lastDay}, so there's still time to get on the scopes. If you need a leave of absence, or think we have your hours wrong, let the ATM or DATM know.`
			: `You didn't meet Indy Center's activity requirement for ${data.quarter.label}: ${requirement}. If you'd like to stay on the roster, need a leave of absence, or think we have your hours wrong, let the ATM or DATM know.`
	);
	let message = $state('');
	// A fresh suggestion for each quarter opened; edits last until the quarter changes.
	$effect(() => {
		message = suggested;
	});

	let note = $state('');
	let busy = $state<'message' | 'emailed' | 'exempt' | 'clear' | 'remove' | null>(null);

	/** Removal is for those ticked who are Not current; anyone else ticked is left alone. */
	const removable = $derived(chosen.filter((row) => row.standing.status === 'not-current'));
	let removeOpen = $state(false);
	let removeReason = $state('');
	let removeError = $state<string | undefined>(undefined);
	let removeForm = $state<HTMLFormElement>();

	function askRemoval() {
		if (removeReason === '') {
			removeReason = `Did not meet the activity requirement for ${data.quarter.label}.`;
		}
		removeError = undefined;
		removeOpen = true;
	}

	/** The reason is in; ask once more before anything is sent. */
	async function confirmRemoval() {
		if (removeReason.trim() === '') {
			removeError = 'Give the reason for the removal.';
			removeOpen = true;
			return;
		}
		const sure = await confirmAction({
			title: `Remove ${plural(removable.length, 'controller')} from the roster?`,
			message:
				"They are removed from the ZID roster on VATUSA, and it can't be undone from here: a home controller has to transfer back, and a visiting controller has to apply again.",
			confirmLabel: `Remove ${plural(removable.length, 'controller')}`,
			danger: true
		});
		if (sure) removeForm?.requestSubmit();
	}

	function reason(standing: Standing, row: Row): string | null {
		if (standing.status === 'not-current') {
			return standing.reason === 'not-enrolled' ? 'No certification, not enrolled' : null;
		}
		if (standing.status !== 'exempt') return null;
		switch (standing.reason) {
			case 'new':
				return 'New this quarter';
			case 'newly-certified':
				return 'Certified this quarter';
			case 'in-training':
				return 'In training';
			case 'staff':
				return row.exemptionNote;
		}
	}

	const plural = (count: number, one: string, many = `${one}s`) =>
		`${count} ${count === 1 ? one : many}`;
</script>

<svelte:head>
	<title>Currency | Training | Indy Center</title>
</svelte:head>

<PageHeader title="Controller currency" class="mb-6" />

<div class="flex max-w-6xl flex-col gap-6">
	<div class="flex flex-wrap items-end gap-4">
		<Field label="Quarter" class="w-40">
			{#snippet children(control)}
				<Select
					{...control}
					value={data.quarter.id}
					onchange={(event) =>
						goto(`?quarter=${encodeURIComponent(event.currentTarget.value)}`, {
							keepFocus: true,
							noScroll: true
						})}
				>
					{#each data.quarters as quarter (quarter.id)}
						<option value={quarter.id}>{quarter.label}</option>
					{/each}
				</Select>
			{/snippet}
		</Field>
		<Text size="small" class="max-w-2xl text-muted-foreground">
			Each quarter, home controllers need {REQUIRED_HOURS.home} hours and visiting controllers
			{REQUIRED_HOURS.visit} hour on Indy Center positions. Hours are read from VATSIM about once a day:
			{data.read.checked} of {data.read.members} controllers read{#if data.read.oldest}, the oldest <Time
					value={data.read.oldest}
					show="datetime"
				/>{/if}.
			{#if data.underWay}This quarter is still under way.{/if}
		</Text>
	</div>

	{#if data.positionsUnreadable}
		<Alert level="caution">
			The CMS's positions can't be read right now, so no hours are counted.
		</Alert>
	{/if}
	{#if form?.error}
		<Alert level="danger">{form.error}</Alert>
	{/if}
	{#if form?.messaged}
		<Alert level={form.messaged.failed.length > 0 ? 'caution' : 'success'}>
			Sent to {plural(form.messaged.sent, 'controller')} on Discord.
			{#if form.messaged.noAccount.length > 0}
				No Discord account linked: {form.messaged.noAccount.join(', ')}.
			{/if}
			{#if form.messaged.failed.length > 0}
				Not sent: {form.messaged.failed.join(', ')}.
			{/if}
		</Alert>
	{/if}

	{#if form?.removal}
		{@const removal = form.removal}
		<Alert
			level={removal.failed.length > 0 || removal.stopped || removal.untried > 0
				? 'caution'
				: 'success'}
		>
			Removed {plural(removal.removed, 'controller')} on VATUSA. The roster here follows within about
			ten minutes; when more than a few leave at once, Health holds the change until you apply it there.
			{#if removal.gone.length > 0}
				Already off the roster: {removal.gone.join(', ')}.
			{/if}
			{#if removal.skipped.length > 0}
				Left alone, since the report no longer has them as Not current: {removal.skipped.join(
					', '
				)}.
			{/if}
			{#if removal.failed.length > 0}
				Not removed: {removal.failed.join(', ')}.
			{/if}
			{#if removal.stopped}
				{removal.stopped}
				{#if removal.untried > 0}{plural(removal.untried, 'other was', 'others were')} not tried.{/if}
			{/if}
		</Alert>
	{/if}

	<div role="group" aria-label="Show" class="flex flex-wrap gap-2">
		{#each STATUSES as { status, label } (status)}
			{#if status !== 'unknown' || counts.unknown > 0}
				<FilterChip bind:pressed={showing[status]} count={counts[status]}>{label}</FilterChip>
			{/if}
		{/each}
	</div>

	{#if shown.length === 0}
		<EmptyState title="Nobody to show" level={2}>
			{data.rows.length === 0 ? 'The roster is empty.' : 'Nobody has the standing picked above.'}
		</EmptyState>
	{:else}
		<Table hideCaption>
			{#snippet caption()}Controllers for {data.quarter.label}{/snippet}
			<thead>
				<tr>
					<Th scope="col">
						<input
							type="checkbox"
							class="size-5 accent-primary"
							aria-label="Select everyone shown"
							checked={allPicked}
							onchange={(event) => pickAll(event.currentTarget.checked)}
						/>
					</Th>
					<Th scope="col">Controller</Th>
					<Th scope="col">Roster</Th>
					<Th scope="col">Holds</Th>
					<Th scope="col">Hours</Th>
					<Th scope="col">Standing</Th>
					<Th scope="col">Email</Th>
					<Th scope="col">Emailed</Th>
					<Th scope="col">Discord</Th>
				</tr>
			</thead>
			<tbody>
				{#each shown as row (row.cid)}
					{@const why = reason(row.standing, row)}
					<tr>
						<td>
							<input
								type="checkbox"
								class="size-5 accent-primary"
								aria-label="Select {row.name}"
								checked={picked.has(row.cid)}
								onchange={(event) =>
									event.currentTarget.checked ? picked.add(row.cid) : picked.delete(row.cid)}
							/>
						</td>
						<Th scope="row">
							<Member name={row.name} cid={row.cid} href="/students/{row.cid}" />
						</Th>
						<td class="whitespace-nowrap">
							{row.membership === 'home' ? 'Home' : 'Visiting'}
							<span class="text-muted-foreground">{row.ratingShort}</span>
						</td>
						<td>
							{#if row.certification}
								<Credential code={row.certification} kind="certification" />
							{:else}
								<span class="text-muted-foreground">None</span>
							{/if}
						</td>
						<td class="whitespace-nowrap tabular-nums">
							{#if row.hours === null}
								<span class="text-muted-foreground">—</span>
							{:else}
								{formatHours(row.hours)}
								<span class="text-muted-foreground">of {row.required}</span>
							{/if}
						</td>
						<td>
							<span class="flex flex-col items-start gap-1">
								<Badge size="sm" pill variant={BADGE[row.standing.status]}>
									{STATUSES.find(({ status }) => status === row.standing.status)?.label}
								</Badge>
								{#if why}
									<Text size="small" class="text-muted-foreground">{why}</Text>
								{:else if row.exemptionNote}
									<Text size="small" class="text-muted-foreground">
										Exempted: {row.exemptionNote}
									</Text>
								{/if}
							</span>
						</td>
						<td class="break-all">{row.email ?? ''}</td>
						<td class="whitespace-nowrap">
							{#if row.emailedAt}<Time value={row.emailedAt} show="datetime" />{/if}
						</td>
						<td class="whitespace-nowrap">
							{#if row.messagedAt}<Time value={row.messagedAt} show="datetime" />{/if}
						</td>
					</tr>
				{/each}
			</tbody>
		</Table>
	{/if}

	<Panel title="With the {plural(chosen.length, 'controller')} selected" level={2}>
		<div class="flex flex-col gap-6">
			<div class="flex flex-wrap items-center gap-3">
				<Button
					variant="secondary"
					disabled={emails.length === 0}
					onclick={() => copy(emails.join(', '), plural(emails.length, 'email'))}
				>
					Copy {plural(emails.length, 'email')}
				</Button>
				<Button
					variant="secondary"
					disabled={chosen.length === 0}
					onclick={() =>
						copy(chosen.map((row) => row.cid).join(', '), plural(chosen.length, 'CID'))}
				>
					Copy {plural(chosen.length, 'CID')}
				</Button>
				<form
					method="POST"
					action="?/markEmailed"
					use:enhance={() => {
						busy = 'emailed';
						return async ({ update }) => {
							await update({ reset: false });
							busy = null;
						};
					}}
				>
					<input type="hidden" name="quarter" value={data.quarter.id} />
					{#each chosen as row (row.cid)}
						<input type="hidden" name="cid" value={row.cid} />
					{/each}
					<Button
						type="submit"
						variant="secondary"
						busy={busy === 'emailed'}
						busyLabel="Marking"
						disabled={chosen.length === 0}
					>
						Mark emailed
					</Button>
				</form>
				{#if chosen.length > emails.length}
					<Text size="small" class="text-muted-foreground">
						{plural(chosen.length - emails.length, 'has', 'have')} no email here: they have never signed
						in to Training.
					</Text>
				{/if}
			</div>

			<form
				method="POST"
				action="?/message"
				class="flex flex-col items-start gap-3"
				use:enhance={async ({ cancel }) => {
					const sure = await confirmAction({
						title: `Message ${plural(chosen.length, 'controller')}?`,
						message: 'Each gets this text from Larry as a private message on Discord.',
						confirmLabel: 'Send'
					});
					if (!sure) return cancel();
					busy = 'message';
					return async ({ update }) => {
						await update({ reset: false });
						busy = null;
					};
				}}
			>
				<input type="hidden" name="quarter" value={data.quarter.id} />
				{#each chosen as row (row.cid)}
					<input type="hidden" name="cid" value={row.cid} />
				{/each}
				<Field label="Discord message" class="w-full max-w-3xl">
					{#snippet children(control)}
						<Textarea {...control} name="message" rows={5} maxlength={1500} bind:value={message} />
					{/snippet}
				</Field>
				<Button
					type="submit"
					busy={busy === 'message'}
					busyLabel="Sending"
					disabled={chosen.length === 0 || message.trim() === ''}
				>
					Send on Discord
				</Button>
			</form>

			<div class="flex flex-wrap items-end gap-3">
				<form
					method="POST"
					action="?/exempt"
					class="flex flex-wrap items-end gap-3"
					use:enhance={() => {
						busy = 'exempt';
						return async ({ update, result }) => {
							await update({ reset: false });
							if (result.type === 'success') note = '';
							busy = null;
						};
					}}
				>
					{#each chosen as row (row.cid)}
						<input type="hidden" name="cid" value={row.cid} />
					{/each}
					<Field label="Exemption note" class="w-80">
						{#snippet children(control)}
							<Input
								{...control}
								name="note"
								maxlength={200}
								placeholder="LOA until June 1"
								bind:value={note}
							/>
						{/snippet}
					</Field>
					<Button
						type="submit"
						variant="secondary"
						busy={busy === 'exempt'}
						busyLabel="Exempting"
						disabled={chosen.length === 0 || note.trim() === ''}
					>
						Exempt
					</Button>
				</form>
				<form
					method="POST"
					action="?/clearExemption"
					use:enhance={() => {
						busy = 'clear';
						return async ({ update }) => {
							await update({ reset: false });
							busy = null;
						};
					}}
				>
					{#each chosen as row (row.cid)}
						<input type="hidden" name="cid" value={row.cid} />
					{/each}
					<Button
						type="submit"
						variant="secondary"
						busy={busy === 'clear'}
						busyLabel="Clearing"
						disabled={!chosen.some((row) => row.exemptionNote !== null)}
					>
						Clear exemption
					</Button>
				</form>
			</div>

			<div class="flex flex-wrap items-center gap-3">
				<Button
					variant="danger"
					busy={busy === 'remove'}
					busyLabel="Removing"
					disabled={data.underWay || removable.length === 0}
					onclick={askRemoval}
				>
					Remove from roster
				</Button>
				<Text size="small" class="text-muted-foreground">
					{#if data.underWay}
						Removal opens once the quarter has ended.
					{:else if chosen.length > removable.length}
						Only the {plural(removable.length, 'controller')} selected who {removable.length === 1
							? 'is'
							: 'are'} Not current would be removed.
					{:else}
						Removes those selected who are Not current from the ZID roster on VATUSA.
					{/if}
				</Text>
			</div>
		</div>
	</Panel>
</div>

<ConfirmDialog
	bind:open={removeOpen}
	title="Remove {plural(removable.length, 'controller')} from the roster"
	confirmLabel="Continue"
	danger
	onconfirm={confirmRemoval}
>
	<!-- novalidate: an empty Reason shows its own words rather than the browser's bubble. -->
	<form
		method="POST"
		action="?/remove"
		novalidate
		bind:this={removeForm}
		use:enhance={() => {
			busy = 'remove';
			return async ({ update, result }) => {
				await update({ reset: false });
				if (result.type === 'success') removeReason = '';
				busy = null;
			};
		}}
	>
		<input type="hidden" name="quarter" value={data.quarter.id} />
		{#each removable as row (row.cid)}
			<input type="hidden" name="cid" value={row.cid} />
		{/each}
		<Field
			label="Reason"
			required
			hint="Kept on each controller's log for training admins. VATUSA records it, and emails it to a visiting controller."
			error={removeError}
		>
			{#snippet children(control)}
				<Textarea {...control} name="reason" rows={3} maxlength={500} bind:value={removeReason} />
			{/snippet}
		</Field>
	</form>
</ConfirmDialog>
