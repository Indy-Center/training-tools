<script lang="ts">
	import { Breadcrumbs, PageHeader } from '@indy-center/centerline-svelte';
	import TrainingRecords from '$lib/components/TrainingRecords.svelte';

	let { data } = $props();

	const person = $derived(data.person);
	const request = $derived(data.request);
	/** The request page's trail, its request crumb linked, then this page. */
	const crumbs = $derived.by(() => {
		const page = `/students/${person.cid}/enrollments/${request.key}`;
		const here = { href: page, label: `${request.course}, ${request.key}` };
		const records = { href: `${page}/records`, label: 'Training records' };
		return data.viewer === 'staff'
			? [{ href: '/waitlist', label: 'Waitlist' }, here, records]
			: [
					data.viewer === 'admin'
						? { href: '/students', label: 'Students' }
						: { href: '/teach', label: 'Teach' },
					{ href: `/students/${person.cid}`, label: person.name },
					here,
					records
				];
	});
</script>

<svelte:head>
	<title>Training records: {request.courseName}, {person.name} | Training | Indy Center</title>
</svelte:head>

<Breadcrumbs items={crumbs} class="mb-4" />
<PageHeader title="Training records" class="mb-6" />

<TrainingRecords
	records={data.records}
	readable={data.vatusaReadable}
	lead={data.lead}
	empty="No training records on VATUSA for this request."
/>
