<script lang="ts">
	import {
		Badge,
		Button,
		Icon,
		Link,
		PageHeader,
		Panel,
		Rating
	} from '@indy-center/centerline-svelte';
	import { mdiArrowLeft, mdiInformationOutline, mdiSchool } from '@mdi/js';
	import NewTabMark from '$lib/components/NewTabMark.svelte';
	import PageColumns from '$lib/components/PageColumns.svelte';

	let { data } = $props();
</script>

<svelte:head>
	<title>Tier 2 Center | Training | Indy Center</title>
</svelte:head>

<div class="mx-auto w-full max-w-7xl px-4 pt-8 pb-16">
	<PageColumns>
		<div>
			<PageHeader title="Tier 2 Center" />
			<div class="mt-3 flex flex-wrap items-center gap-2">
				<Rating rating={data.ratingShort} focusable />
				<Badge variant="purple" size="sm">Self-led course</Badge>
			</div>
		</div>

		<Panel title="About this course" level={2}>
			{#snippet icon()}<Icon path={mdiInformationOutline} />{/snippet}
			<div class="flex flex-col gap-4">
				<p>
					Our enroute sectors are designated Tier 2: controllers need a specific endorsement to
					staff them.
				</p>
				<p>
					The Tier 2 Center endorsement is earned through a self-led course on the VATUSA Academy.
					There's no waitlist and no teacher to schedule with — work through the material at your
					own pace.
				</p>
				<p class="text-muted-foreground">
					Once you've completed the course, the training staff will add the endorsement to your
					record.
				</p>
			</div>
		</Panel>

		<Panel title="Get started" level={2}>
			{#snippet icon()}<Icon path={mdiSchool} />{/snippet}
			<div class="flex flex-col items-start gap-4">
				{#if data.courseUrl}
					<Button href={data.courseUrl} target="_blank" rel="noopener noreferrer">
						Open the Tier 2 course
						<NewTabMark class="ml-1" />
					</Button>
				{:else}
					<p>Please contact the training staff to enroll in ZID Tier 2 self-certification.</p>
				{/if}
				<p>
					<Link href="/" class="inline-flex min-h-6 items-center gap-1"
						><Icon path={mdiArrowLeft} />Back to training home</Link
					>
				</p>
			</div>
		</Panel>
	</PageColumns>
</div>
