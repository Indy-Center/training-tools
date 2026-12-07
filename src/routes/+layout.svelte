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
	import { LOGOUT_URL, loginUrl } from '$lib/identity-links';
	import { currentNavPath, navigation } from '$lib/navigation';
	import { atcRating, displayName } from '$lib/user';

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
					rating: atcRating(data.user)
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
	<main id="main" class="flex w-full flex-1 flex-col">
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
