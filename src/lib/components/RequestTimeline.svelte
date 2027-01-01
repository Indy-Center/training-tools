<script lang="ts">
	import type { Snippet } from 'svelte';
	import { Badge, Link, Panel, Steps } from '@indy-center/centerline-svelte';
	import { formatCardDate } from '$lib/format';
	import type { TimelineStep } from '$lib/own-timeline';

	/**
	 * One request's timeline, the same panel wherever it is drawn: the course,
	 * the request's steps (`ownTimeline()`) and, under them, a link to its
	 * training records. On `/` it is the student's "Your training request"; the
	 * request's page and the student's page draw it for staff and teachers.
	 */
	type Props = {
		title: string;
		/** "Simple Ground Control (S-GC)". */
		course: string;
		steps: TimelineStep[];
		/** Where the training records are, and how the link reads; none when there is no page to open. */
		records: { href: string; text: string } | null;
		/** The steps' name for a screen reader. */
		label?: string;
		/** Beside the course: the request's status, or a link to its page. */
		beside?: Snippet;
		/** Under the course: what the course is, on the student's own page. */
		about?: Snippet;
	};

	let { title, course, steps, records, label = title, beside, about }: Props = $props();

	// Each date is a facility day, the same in every zone, written as text: Steps can't take a
	// `Time` per step from a list.
	let drawn = $derived(
		steps.map(({ label, state, said, date, detail, link }) => ({
			label,
			state,
			said,
			date: date ? formatCardDate(date, 'long') : null,
			detail,
			link
		}))
	);
</script>

<Panel {title} level={2}>
	<div class="flex flex-wrap items-center gap-2">
		<Badge size="sm">{course}</Badge>
		{@render beside?.()}
	</div>
	{@render about?.()}
	<div class={[!about && 'mt-4']}>
		<Steps steps={drawn} aria-label={label} />
	</div>
	{#if records}
		<p class="mt-5 border-t border-border pt-4 text-sm">
			<Link href={records.href}>{records.text}</Link>
		</p>
	{/if}
</Panel>
