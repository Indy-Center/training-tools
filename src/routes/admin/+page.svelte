<script lang="ts">
	import { enhance } from '$app/forms';
	import { invalidateAll } from '$app/navigation';
	import {
		Alert,
		Badge,
		Button,
		Card,
		ConfirmDialog,
		EmptyState,
		Icon,
		Link,
		Member,
		PageHeader,
		Panel,
		Text,
		Time
	} from '@indy-center/centerline-svelte';
	import {
		mdiAccountGroup,
		mdiAccountMinusOutline,
		mdiCheckCircleOutline,
		mdiClipboardAlertOutline,
		mdiFileAlertOutline,
		mdiSwapHorizontal
	} from '@mdi/js';
	import { enrollmentPagePath } from '$lib/card-page';
	import { findCourse } from '$lib/courses';
	import { healthSummary, summaryTitle } from '$lib/health';
	import { CRON_INTERVAL_MINUTES } from '$lib/job-health';

	let { data, form } = $props();

	const summary = $derived(
		healthSummary({
			held: data.rosterHold?.members.length ?? 0,
			stuck: data.stuck.length,
			unfiled: data.gradesheets.length,
			corrections: data.corrections.length,
			deletes: data.deletes.length,
			cardMoves: data.cardMoves.length,
			dropdowns: data.dropdowns !== null
		})
	);

	/** The request being retried, so only its button shows as busy. */
	let retryingId = $state<string | null>(null);
	let applyingHold = $state(false);
	let confirmingHold = $state(false);
	let holdForm = $state<HTMLFormElement>();
</script>

<svelte:head>
	<title>Health | Training | Indy Center</title>
</svelte:head>

<PageHeader title="Health" class="mb-6">
	What the app couldn’t finish on its own, and needs you to finish.
</PageHeader>

<div class="flex max-w-3xl flex-col gap-6">
	{#if summary.length > 0}
		<Alert level="caution" title={summaryTitle(summary.length)}>
			<ul class="flex flex-col gap-1">
				{#each summary as line (line.href)}
					<li><Link href={line.href}>{line.text}</Link></li>
				{/each}
			</ul>
		</Alert>
	{:else}
		<Card>
			<EmptyState title="Nothing needs you" level={2}>
				{#snippet icon()}<Icon path={mdiCheckCircleOutline} />{/snippet}
				Every request is on the board, and no roster change, gradesheet or card is waiting.
			</EmptyState>
		</Card>
	{/if}

	{#if data.rosterHold || form?.holdError}
		<Panel title="Held roster change" level={2} flush id="hold">
			{#snippet icon()}<Icon path={mdiAccountMinusOutline} />{/snippet}
			{#if form?.holdError}
				<div class="px-4 pt-4"><Alert level="danger">{form.holdError}</Alert></div>
			{/if}

			{#if data.rosterHold}
				<Text class="px-4 pt-4">
					VATUSA's roster dropped more members than one sync may remove, so none were removed. The
					hold started <Time value={data.rosterHold.startedAt} show="datetime" /> and applies by itself
					<Time value={data.rosterHold.appliesAt} show="datetime" />, to whoever is still missing
					then. If these members really have left, apply it now.
				</Text>
				<ul class="mt-3 grid border-t border-border px-4 py-2 sm:grid-cols-2">
					{#each data.rosterHold.members as member (member.cid)}
						<li class="py-1.5"><Member name={member.name} cid={member.cid} /></li>
					{/each}
				</ul>
				<form
					bind:this={holdForm}
					method="POST"
					action="?/applyRosterHold"
					class="border-t border-border px-4 py-3"
					use:enhance={() => {
						applyingHold = true;
						return async ({ update }) => {
							await update();
							await invalidateAll();
							applyingHold = false;
						};
					}}
				>
					{#each data.rosterHold.members as member (member.cid)}
						<input type="hidden" name="cid" value={member.cid} />
					{/each}
					<Button
						variant="secondary"
						size="sm"
						busy={applyingHold}
						busyLabel="Applying"
						onclick={() => (confirmingHold = true)}
					>
						Apply now
					</Button>
				</form>

				<ConfirmDialog
					bind:open={confirmingHold}
					title="Remove {data.rosterHold.members.length} members from the roster?"
					confirmLabel="Remove {data.rosterHold.members.length} members"
					danger
					onconfirm={() => holdForm?.requestSubmit()}
				>
					<p>
						{data.rosterHold.members.map((member) => member.name).join(', ')} are removed now, rather
						than when the hold applies by itself (<Time
							value={data.rosterHold.appliesAt}
							show="datetime"
						/>).
					</p>
				</ConfirmDialog>
			{/if}
		</Panel>
	{/if}

	{#if data.stuck.length > 0 || form?.retryError}
		<Panel title="Requests not on the TRK board" level={2} flush id="requests">
			{#snippet icon()}<Icon path={mdiClipboardAlertOutline} />{/snippet}
			{#if form?.retryError}
				<div class="px-4 pt-4"><Alert level="danger">{form.retryError}</Alert></div>
			{/if}

			{#if data.stuck.length > 0}
				<Text class="px-4 pt-4">
					Filing these failed {data.maxAttempts} times, so they are no longer retried. Staff cannot see
					them on the board. Fix what the error describes, then retry.
				</Text>
				<ul class="mt-3 divide-y divide-border border-t border-border">
					{#each data.stuck as request (request.id)}
						<li class="flex flex-wrap items-start justify-between gap-3 px-4 py-3">
							<div class="min-w-0 flex-1">
								<div class="flex flex-wrap items-center gap-2">
									<Member name={request.name} cid={request.cid} href="/students/{request.cid}" />
									<Badge size="sm">{request.course}</Badge>
								</div>
								<Text size="small" class="mt-1">
									{findCourse(request.course)?.name ?? request.course} · requested
									<Time value={request.createdAt} show="datetime" />
								</Text>
								{#if request.error}
									<Text size="small" class="mt-1 font-mono break-words text-destructive">
										{request.error}
									</Text>
								{/if}
							</div>

							<form
								method="POST"
								action="?/retry"
								use:enhance={() => {
									retryingId = request.id;
									return async ({ update }) => {
										await update();
										// A failed retry changes the row too — its error and where it
										// sits — and `update()` only reloads after a success.
										await invalidateAll();
										retryingId = null;
									};
								}}
							>
								<input type="hidden" name="id" value={request.id} />
								<Button
									type="submit"
									variant="secondary"
									size="sm"
									busy={retryingId === request.id}
									busyLabel="Retrying"
									disabled={retryingId !== null && retryingId !== request.id}
								>
									Retry now
								</Button>
							</form>
						</li>
					{/each}
				</ul>
			{/if}
		</Panel>
	{/if}

	{#if data.gradesheets.length > 0}
		<Panel title="Gradesheets not on VATUSA" level={2} flush id="gradesheets">
			{#snippet icon()}<Icon path={mdiFileAlertOutline} />{/snippet}
			<ul class="divide-y divide-border">
				{#each data.gradesheets as gradesheet (gradesheet.id)}
					<li class="flex flex-wrap items-start justify-between gap-3 px-4 py-3">
						<div class="min-w-0 flex-1">
							<div class="flex flex-wrap items-center gap-2">
								<Member
									name={gradesheet.student.name}
									cid={gradesheet.student.cid}
									href="/students/{gradesheet.student.cid}"
								/>
								<Badge size="sm">{gradesheet.plan}</Badge>
							</div>
							<Text size="small" class="mt-1">
								Lesson <Time value={gradesheet.startedAt} show="datetime" />
							</Text>
							<Text size="small" class="mt-1 text-destructive">
								{#if gradesheet.why.is === 'too-long'}
									Too long for VATUSA by about {gradesheet.why.by.toLocaleString('en-US')} characters.
									Shorten the comments, then it is filed.
								{:else if gradesheet.why.message}
									Not filed after an hour; retried every {CRON_INTERVAL_MINUTES} minutes:
									<span class="font-mono break-words">{gradesheet.why.message}</span>
								{:else}
									Not filed after an hour; retried every {CRON_INTERVAL_MINUTES} minutes.
								{/if}
							</Text>
						</div>
						<Button variant="secondary" size="sm" href="/gradesheets/{gradesheet.id}">
							Open gradesheet
						</Button>
					</li>
				{/each}
			</ul>
		</Panel>
	{/if}

	{#snippet behindPanel(title: string, id: string, rows: typeof data.corrections, since: string)}
		<Panel {title} level={2} flush {id}>
			{#snippet icon()}<Icon path={mdiFileAlertOutline} />{/snippet}
			<ul class="divide-y divide-border">
				{#each rows as row (row.id)}
					<li class="flex flex-wrap items-start justify-between gap-3 px-4 py-3">
						<div class="min-w-0 flex-1">
							<div class="flex flex-wrap items-center gap-2">
								<Member
									name={row.student.name}
									cid={row.student.cid}
									href="/students/{row.student.cid}"
								/>
								<Badge size="sm">{row.plan}</Badge>
							</div>
							<Text size="small" class="mt-1 text-muted-foreground">
								{since}
								<Time value={row.since} show="datetime" />; retried every {CRON_INTERVAL_MINUTES}
								minutes
							</Text>
							{#if row.message}
								<Text size="small" class="mt-1 font-mono break-words text-destructive">
									{row.message}
								</Text>
							{/if}
						</div>
						<Button variant="secondary" size="sm" href="/gradesheets/{row.id}">
							Open gradesheet
						</Button>
					</li>
				{/each}
			</ul>
		</Panel>
	{/snippet}

	{#if data.corrections.length > 0}
		{@render behindPanel('Corrections not on VATUSA', 'corrections', data.corrections, 'Corrected')}
	{/if}

	{#if data.deletes.length > 0}
		{@render behindPanel('Voided gradesheets still on VATUSA', 'deletes', data.deletes, 'Voided')}
	{/if}

	{#if data.cardMoves.length > 0}
		<Panel title="Card moves Jira refused" level={2} flush id="card-moves">
			{#snippet icon()}<Icon path={mdiSwapHorizontal} />{/snippet}
			<ul class="divide-y divide-border">
				{#each data.cardMoves as move (move.id)}
					<li class="flex flex-wrap items-start justify-between gap-3 px-4 py-3">
						<div class="min-w-0 flex-1">
							<div class="flex flex-wrap items-center gap-2">
								<Member
									name={move.student.name}
									cid={move.student.cid}
									href="/students/{move.student.cid}"
								/>
								{#if move.issueKey}
									<span class="font-mono text-sm text-muted-foreground">{move.issueKey}</span>
								{/if}
							</div>
							<Text size="small" class="mt-1 text-muted-foreground">
								To {move.to}, after {move.plan} · refused since
								<Time value={move.since} show="datetime" />; retried every {CRON_INTERVAL_MINUTES}
								minutes
							</Text>
							{#if move.message}
								<Text size="small" class="mt-1 font-mono break-words text-destructive">
									{move.message}
								</Text>
							{/if}
						</div>
						{#if move.issueKey}
							<Button
								variant="secondary"
								size="sm"
								href={enrollmentPagePath(move.student.cid, move.issueKey)}
							>
								Open card
							</Button>
						{/if}
					</li>
				{/each}
			</ul>
		</Panel>
	{/if}

	{#if data.dropdowns}
		<Panel title="TRK’s teacher dropdowns" level={2} id="dropdowns">
			{#snippet icon()}<Icon path={mdiAccountGroup} />{/snippet}
			<Text>
				The teacher roster changed, and TRK’s Teacher or RE Instructor dropdown no longer matches
				it. Jira cannot be updated from here for this project, so make these changes by hand on the
				Student Enrollment issue type:
			</Text>
			<ul class="mt-2 list-disc pl-5">
				{#each data.dropdowns.lines as line (line)}
					<li>{line}</li>
				{/each}
			</ul>
			<Text size="small" class="mt-3">
				Checked <Time value={data.dropdowns.checkedAt} show="datetime" />.
			</Text>
		</Panel>
	{/if}
</div>
