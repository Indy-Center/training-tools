<script lang="ts">
	import { ErrorPage } from '@indy-center/centerline-svelte';
	import { page } from '$app/state';
	import { errorLinks, errorTitle } from '$lib/error-page';
</script>

<svelte:head>
	<title>{errorTitle(page.status)}</title>
</svelte:head>

<ErrorPage
	status={page.status}
	message={page.error?.message}
	path={page.url.pathname}
	home="/"
	links={errorLinks(!!page.data.user)}
/>
