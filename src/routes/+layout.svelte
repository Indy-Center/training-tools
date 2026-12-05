<script lang="ts">
	import '../app.css';
	import {
		Footer,
		Header,
		INDY_CENTER_APPS,
		setColorScheme,
		setTimeZone,
		Toaster
	} from '@indy-center/centerline-svelte';
	import { page } from '$app/state';
	import { keepsDarkBackdrop } from '$lib/centerline-routes';
	import { LOGOUT_URL, loginUrl } from '$lib/identity-links';
	import { currentNavPath, navigation } from '$lib/navigation';
	import { displayName } from '$lib/user';

	let { children, data } = $props();

	// The same fallback as the hook's in src/hooks.server.ts.
	setColorScheme({ fallback: 'dark' });
	// No saveToProfile: identity has no time-zone field yet, so the choice lives
	// in the shared cookie alone.
	setTimeZone(() => data.timeZone);

	const app = INDY_CENTER_APPS.find((app) => app.label === 'Training');

	// Identity gives no pilot rating.
	let member = $derived(
		data.user
			? {
					name: displayName(data.user),
					cid: data.user.cid,
					rating: data.user.rating ?? undefined
				}
			: undefined
	);

	let isHomePage = $derived(page.url.pathname === '/');
</script>

<div class="flex min-h-screen w-full flex-col">
	<Header
		{app}
		nav={navigation(data)}
		current={currentNavPath(page.url, data.roles, page.data.own === true)}
		{member}
		signInHref={loginUrl(page.url.href)}
		signOutHref={LOGOUT_URL}
	/>
	<!-- Page bodies keep today's dark backdrop until each is restyled, in Centerline's
	     dark scheme so its parts there (Link) take their dark colours. -->
	<main
		id="main"
		data-theme={keepsDarkBackdrop(page.route.id, page.error !== null) ? 'dark' : undefined}
		class={[
			'flex w-full flex-1 flex-col',
			keepsDarkBackdrop(page.route.id, page.error !== null) && 'bg-gray-900'
		]}
	>
		{#if isHomePage}
			{@render children?.()}
		{:else}
			<div class="mx-auto w-full max-w-6xl px-4 py-8">
				{@render children?.()}
			</div>
		{/if}
	</main>
	<Footer />
</div>
<!-- The one Toaster: toasts raised in the browser, or by an action's toastFromServer(). -->
<Toaster />
