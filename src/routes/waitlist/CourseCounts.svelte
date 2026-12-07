<script lang="ts">
	import { Badge, Icon, Panel } from '@indy-center/centerline-svelte';
	import { mdiChartBar, mdiInformationOutline } from '@mdi/js';
	import { formatWeeksRange, type WeeksRange } from '$lib/courses';

	/** Headcounts per course, for any signed-in member: nobody is named. */
	let {
		courses,
		myCourse = null
	}: {
		courses: {
			code: string;
			label: string;
			waiting: number;
			inTraining: number;
			estimatedWeeks: WeeksRange | null;
		}[];
		/** The viewer's own course, to pick it out. */
		myCourse?: string | null;
	} = $props();
</script>

<Panel title="By course" level={2} flush>
	{#snippet icon()}<Icon path={mdiChartBar} />{/snippet}
	<ul class="divide-y divide-border">
		{#each courses as course (course.code)}
			{@const isMine = myCourse === course.code}
			<li class="px-4 py-4">
				<div class="flex flex-wrap items-center gap-2">
					<span class="font-medium text-foreground">{course.label}</span>
					{#if isMine}
						<Badge size="sm">Your course</Badge>
					{/if}
				</div>
				<dl class="mt-3 grid grid-cols-3 gap-4 text-sm">
					<div>
						<dt class="text-muted-foreground">Waiting</dt>
						<dd class="mt-1 text-lg font-semibold text-foreground">{course.waiting}</dd>
					</div>
					<div>
						<dt class="text-muted-foreground">In training</dt>
						<dd class="mt-1 text-lg font-semibold text-foreground">{course.inTraining}</dd>
					</div>
					<div>
						<dt class="text-muted-foreground">Course length</dt>
						<dd class="mt-1 text-lg font-semibold text-foreground">
							{#if course.estimatedWeeks}
								{formatWeeksRange(course.estimatedWeeks)}
							{:else}
								<span class="text-sm font-normal text-muted-foreground">Not estimated yet</span>
							{/if}
						</dd>
					</div>
				</dl>
			</li>
		{/each}
	</ul>
</Panel>

<Panel title="Reading these numbers" level={2}>
	{#snippet icon()}<Icon path={mdiInformationOutline} />{/snippet}
	<div class="space-y-3 text-sm">
		<p>
			<span class="font-medium text-foreground">Waiting</span> is everyone with a request for the course
			who doesn't have a teacher yet. The queue is generally first come, first served, but we also take
			into account other factors.
		</p>
		<p>
			<span class="font-medium text-foreground">In training</span> is everyone working with a teacher
			now, or waiting on their rating exam.
		</p>
		<p>
			<span class="font-medium text-foreground">Course length</span> is an estimate, not a measurement:
			it assumes one lesson a week, with some margin for missed weeks. How long it takes you depends on
			availability and the need to repeat lessons.
		</p>
	</div>
</Panel>
