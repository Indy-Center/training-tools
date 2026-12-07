<script lang="ts">
	import { Icon, Panel } from '@indy-center/centerline-svelte';
	import { mdiAccountClock } from '@mdi/js';
	import { findCourse, formatWeeksRange } from '$lib/courses';
	import { NOTIFICATION_LABELS } from '$lib/enrollment-status';
	import type { NotificationPreference } from '$lib/db/schema/enrollments';

	/**
	 * The viewer's own place in their course's queue. Always the first thing on
	 * `/waitlist` for someone who is waiting — including staff, who can be on the
	 * waitlist themselves.
	 */
	let {
		mine
	}: {
		mine: {
			course: string;
			notification: NotificationPreference | null;
			ahead: number;
			waiting: number;
		};
	} = $props();

	const myCourse = $derived(findCourse(mine.course));
</script>

{#if myCourse}
	<Panel title="Your place" level={2}>
		{#snippet icon()}<Icon path={mdiAccountClock} />{/snippet}
		<p>
			You're
			<span class="font-medium text-foreground">#{mine.ahead + 1}</span>
			of {mine.waiting} waiting for {myCourse.label}.
			{#if myCourse.estimatedWeeks}
				Once you start, the course takes about
				<span class="font-medium text-foreground">{formatWeeksRange(myCourse.estimatedWeeks)}</span
				>.
			{/if}
		</p>
		<p class="mt-2 text-muted-foreground">
			Training staff will reach out when a teacher is assigned.
			{#if mine.notification}
				You will be contacted by
				<span class="text-foreground">{NOTIFICATION_LABELS[mine.notification]}</span>.
			{/if}
		</p>
	</Panel>
{/if}
