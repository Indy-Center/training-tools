<script lang="ts">
	import { untrack } from 'svelte';
	import { enhance } from '$app/forms';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import {
		Alert,
		Breadcrumbs,
		Button,
		Combobox,
		Field,
		Fieldset,
		Link,
		PageHeader,
		Radio,
		Select,
		Textarea
	} from '@indy-center/centerline-svelte';
	import { NOTIFICATION_PREFERENCES } from '$lib/db/schema/enrollments';
	import { NOTIFICATION_LABELS } from '$lib/enrollment-status';

	let { data, form } = $props();

	type Person = { cid: string; name: string };

	// What the page starts from: what a refused post sent back, else the address
	// (which is how a choice reaches the load, for its refusal and warnings).
	const start = untrack(() => ({
		cid: form?.values?.cid ?? page.url.searchParams.get('cid'),
		course: form?.values?.course ?? page.url.searchParams.get('course') ?? '',
		contact: form?.values?.notificationPreference || 'discord',
		availability: form?.values?.availability ?? '',
		who: data.people.find(
			(p: Person) => p.cid === (form?.values?.cid ?? page.url.searchParams.get('cid'))
		)
	}));
	let who = $state<Person | null>(start.who ?? null);
	let course = $state(start.course);
	let contact = $state(start.contact);
	let availability = $state(start.availability);
	let tried = $state(false);
	let saving = $state(false);
	/** Said once it saved; kept while the form is cleared for the next. */
	let done = $state<string | null>(null);

	// A choice is sent to the load so it can say what is open and what to warn of.
	$effect(() => {
		const cid = who?.cid ?? '';
		const params = page.url.searchParams;
		if (cid === (params.get('cid') ?? '') && course === (params.get('course') ?? '')) return;
		const next = new URLSearchParams();
		if (cid) next.set('cid', cid);
		if (course) next.set('course', course);
		goto(`?${next}`, { replaceState: true, keepFocus: true, noScroll: true });
	});

	let chosen = $derived(data.chosen && data.chosen.cid === who?.cid ? data.chosen : null);
	let controllerError = $derived(
		chosen?.open
			? `${chosen.name} already has an open request for ${chosen.open.course}.`
			: (form?.errors?.cid ?? (tried && !who ? 'Choose a controller.' : undefined))
	);
</script>

<svelte:head>
	<title>Enroll a controller | Training | Indy Center</title>
</svelte:head>

<div class="mx-auto max-w-3xl">
	<Breadcrumbs
		items={[
			{ href: '/waitlist', label: 'Waitlist' },
			{ href: '/waitlist/enroll', label: 'Enroll a controller' }
		]}
		class="mb-4"
	/>
	<PageHeader title="Enroll a controller" class="mb-6" />

	{#if done}
		<Alert level="success" class="mb-6">
			{done}
			<Link href="/waitlist">Back to the waitlist</Link>
		</Alert>
	{/if}

	<form
		method="POST"
		action="?/enroll"
		novalidate
		class="flex flex-col gap-6"
		use:enhance={() => {
			saving = true;
			tried = true;
			return async ({ result, update }) => {
				if (result.type === 'success') {
					done = (result.data as { enrolled?: string } | undefined)?.enrolled ?? null;
					who = null;
					course = '';
					availability = '';
					tried = false;
				}
				await update({ reset: result.type === 'success' });
				saving = false;
			};
		}}
	>
		<Field
			label="Controller"
			required
			hint="Anyone on the roster. Search by name or CID."
			error={controllerError}
		>
			{#snippet children(control)}
				<Combobox
					{...control}
					name="cid"
					options={data.people}
					getText={(p: Person) => `${p.name} ${p.cid}`}
					getKey={(p: Person) => p.cid}
					bind:value={who}
					oninput={() => (done = null)}
				>
					{#snippet option(p: Person)}
						<span class="flex-1">{p.name}</span>
						<span class="font-mono text-sm text-muted-foreground">{p.cid}</span>
					{/snippet}
				</Combobox>
			{/snippet}
		</Field>

		<div>
			<Field
				label="Course"
				required
				error={form?.errors?.course ?? (tried && !course ? 'Choose a course.' : undefined)}
			>
				{#snippet children(control)}
					<Select {...control} name="course" bind:value={course}>
						<option value="">Choose a course</option>
						{#each data.courses as c (c.code)}
							<option value={c.code}>{c.name} ({c.code})</option>
						{/each}
					</Select>
				{/snippet}
			</Field>
			{#if chosen && chosen.warnings.length > 0}
				<Alert level="caution" class="mt-3">
					{#each chosen.warnings as warning (warning)}
						<p>{warning}</p>
					{/each}
					<p>You can enroll them anyway.</p>
				</Alert>
			{/if}
		</div>

		<Fieldset legend="Contact by" error={form?.errors?.notificationPreference}>
			<div class="flex flex-wrap gap-x-6">
				{#each NOTIFICATION_PREFERENCES as preference (preference)}
					<Radio
						label={NOTIFICATION_LABELS[preference]}
						name="notificationPreference"
						value={preference}
						bind:group={contact}
					/>
				{/each}
			</div>
		</Fieldset>

		<Field
			label="Availability"
			hint="Optional. They can fill it in themselves on their own page."
			error={form?.errors?.availability}
		>
			{#snippet children(control)}
				<Textarea {...control} name="availability" rows={3} bind:value={availability} />
			{/snippet}
		</Field>

		<div class="flex flex-wrap gap-3">
			<Button type="submit" disabled={saving || Boolean(chosen?.open)}>Enroll</Button>
			<Button variant="secondary" href="/waitlist">Cancel</Button>
		</div>
	</form>
</div>
