<script lang="ts">
	import { enhance } from '$app/forms';
	import {
		Badge,
		Button,
		Credential,
		EmptyState,
		Field,
		Icon,
		Link,
		Panel,
		Text,
		Textarea,
		Time
	} from '@indy-center/centerline-svelte';
	import {
		mdiAccountGroup,
		mdiCertificate,
		mdiClipboardTextOutline,
		mdiCommentTextOutline,
		mdiSchool,
		mdiSeal,
		mdiTimelineClockOutline
	} from '@mdi/js';
	import { findCredential } from '$lib/certifications';
	import PagedList from '$lib/components/PagedList.svelte';
	import type { TimelineEntry } from '$lib/server/timeline';

	/**
	 * A person's log, one per person, titled "Log": whatever page they are on,
	 * the entries are `getTimeline(cid)`'s, newest first, five to a page. On a
	 * page, "timeline" is a request's steps (`RequestTimeline.svelte`); this
	 * component and its reader keep their older names.
	 */
	let {
		entries,
		names = {},
		commentAction,
		commentError,
		class: cls = ''
	}: {
		entries: TimelineEntry[];
		/** CID to display name, for whoever made each change. */
		names?: Record<string, string>;
		/** The form action that saves a comment; left out where the viewer may not comment. */
		commentAction?: string;
		/** What the action said was wrong with the text. */
		commentError?: string;
		class?: string;
	} = $props();

	let comment = $state('');
	let posting = $state(false);

	const PER_PAGE = 5;
	let page = $state(1);

	const KINDS = {
		roster: mdiAccountGroup,
		teacher: mdiSchool,
		request: mdiClipboardTextOutline,
		qualification: mdiSeal,
		certification: mdiCertificate,
		comment: mdiCommentTextOutline
	} as const;
</script>

<Panel title="Log" level={2} flush class={cls}>
	{#snippet icon()}<Icon path={mdiTimelineClockOutline} />{/snippet}
	{#if commentAction}
		<form
			method="POST"
			action={commentAction}
			class="flex flex-col gap-3 border-b border-border px-4 py-4"
			use:enhance={() => {
				posting = true;
				return async ({ result, update }) => {
					await update({ reset: false });
					posting = false;
					if (result.type === 'success') {
						comment = '';
						page = 1;
					}
				};
			}}
		>
			<Field label="Add a comment" error={commentError}>
				{#snippet children(control)}
					<Textarea {...control} name="comment" rows={3} bind:value={comment} />
				{/snippet}
			</Field>
			<div>
				<Button type="submit" variant="secondary" busy={posting} busyLabel="Adding">
					Add comment
				</Button>
			</div>
		</form>
	{/if}
	{#if entries.length === 0}
		<EmptyState size="inline" class="px-4 py-6">
			Nothing has been recorded for this controller yet.
		</EmptyState>
	{:else}
		<PagedList items={entries} perPage={PER_PAGE} bind:page label="Log pages">
			{#snippet children(shown)}
				{#each shown as entry, index (index)}
					{@const credential = entry.tag ? findCredential(entry.tag) : undefined}
					<li class="flex gap-3 px-4 py-3">
						<Icon path={KINDS[entry.kind]} class="mt-0.5 shrink-0 text-muted-foreground" />
						<div class="min-w-0">
							<!-- One run of text, not a row: a long title starts beside its badge and wraps under it. -->
							<div>
								{#if entry.tag}
									<span class="mr-1 inline-flex align-middle">
										<Credential
											code={entry.tag}
											name={credential?.name ?? null}
											kind={credential?.kind ?? null}
										/>
									</span>
								{/if}
								{#if entry.kind === 'comment'}
									<span class="font-medium">
										{(entry.actor && names[entry.actor]) || entry.actor} commented
									</span>
								{:else if entry.href}
									<Link href={entry.href}>{entry.title}</Link>
								{:else}
									<span>{entry.title}</span>
								{/if}
								{#if entry.flag}<span class="ml-1 inline-flex align-middle"
										><Badge size="sm" pill variant="orange">{entry.flag}</Badge></span
									>{/if}
							</div>
							{#if entry.detail && entry.kind === 'comment'}
								<Text class="mt-1 whitespace-pre-line">{entry.detail}</Text>
							{:else if entry.detail}
								<Text size="small" class="mt-1 whitespace-pre-line text-muted-foreground">
									{entry.detail}
								</Text>
							{/if}
							<Text size="small" class="mt-1 text-muted-foreground">
								<Time
									value={entry.at}
									show={entry.day ? 'date' : 'datetime'}
								/>{#if entry.actor && entry.kind !== 'comment'}{' '}·
									{#if names[entry.actor]}{names[entry.actor]}{:else}<span class="font-mono"
											>{entry.actor}</span
										>{/if}{/if}
							</Text>
						</div>
					</li>
				{/each}
			{/snippet}
		</PagedList>
	{/if}
</Panel>
