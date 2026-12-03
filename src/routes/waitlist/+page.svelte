<script lang="ts">
	import { Button, PageHeader } from '@indy-center/centerline-svelte';
	import CourseCounts from './CourseCounts.svelte';
	import ManagePanel from './ManagePanel.svelte';
	import YourPlace from './YourPlace.svelte';

	let { data, form } = $props();
</script>

<svelte:head>
	<title>Waitlist | Training | Indy Center</title>
	<meta
		name="description"
		content="How many controllers are waiting for and in training for each Indy Center course, and how long each course takes."
	/>
</svelte:head>

{#if data.sheet}
	<PageHeader title="Waitlist" class="mb-6">
		{#snippet actions()}
			<Button href="/waitlist/enroll">Enroll a controller</Button>
		{/snippet}
	</PageHeader>
{:else}
	<PageHeader title="Waitlist" class="mb-6">
		How many controllers are waiting for each course, how many are in training now, and roughly how
		long each course takes once you start.
	</PageHeader>
{/if}

<div class="space-y-6">
	<!-- First, always: staff can be on the waitlist too. -->
	{#if data.mine}
		<YourPlace mine={data.mine} />
	{/if}

	<!-- Present only for training:students:manage; the load sends nobody else the rows. -->
	{#if data.sheet}
		<div>
			<ManagePanel
				rows={data.sheet.rows}
				leftTheRoster={data.sheet.leftTheRoster}
				vatusaKeySet={data.sheet.vatusaKeySet}
				removalReasons={data.sheet.removalReasons}
				{form}
			/>
		</div>
	{/if}

	<!-- The counts are for members deciding whether to enroll; the sheet already
	     says more, so staff are not shown both. -->
	{#if !data.sheet}
		<CourseCounts courses={data.courses} myCourse={data.mine?.course ?? null} />
	{/if}
</div>
