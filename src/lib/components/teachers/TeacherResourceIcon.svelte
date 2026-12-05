<script lang="ts">
	import { Icon } from '@indy-center/centerline-svelte';
	import {
		mdiAirplane,
		mdiBookOpenVariant,
		mdiCalendar,
		mdiClipboardText,
		mdiFileDocument,
		mdiFormSelect,
		mdiGoogleDrive,
		mdiHeadset,
		mdiHelpCircle,
		mdiLinkVariant,
		mdiMap,
		mdiRadar,
		mdiSchool,
		mdiTable,
		mdiVideo,
		mdiWeb,
		mdiYoutube
	} from '@mdi/js';
	import type { TeacherResourceIconName } from '$lib/teacher-resources';

	let { name, class: className }: { name: TeacherResourceIconName; class?: string } = $props();

	// @mdi/js dropped its brand icons, so Discord's path (MDI's `discord`) is kept here.
	const mdiDiscord =
		'm22 24l-5.25-5l.63 2H4.5A2.5 2.5 0 0 1 2 18.5v-15A2.5 2.5 0 0 1 4.5 1h15A2.5 2.5 0 0 1 22 3.5V24M12 6.8c-2.68 0-4.56 1.15-4.56 1.15c1.03-.92 2.83-1.45 2.83-1.45l-.17-.17c-1.69.03-3.22 1.2-3.22 1.2c-1.72 3.59-1.61 6.69-1.61 6.69c1.4 1.81 3.48 1.68 3.48 1.68l.71-.9c-1.25-.27-2.04-1.38-2.04-1.38S9.3 14.9 12 14.9s4.58-1.28 4.58-1.28s-.79 1.11-2.04 1.38l.71.9s2.08.13 3.48-1.68c0 0 .11-3.1-1.61-6.69c0 0-1.53-1.17-3.22-1.2l-.17.17s1.8.53 2.83 1.45c0 0-1.88-1.15-4.56-1.15m-2.07 3.79c.65 0 1.18.57 1.17 1.27c0 .69-.52 1.27-1.17 1.27c-.64 0-1.16-.58-1.16-1.27c0-.7.51-1.27 1.16-1.27m4.17 0c.65 0 1.17.57 1.17 1.27c0 .69-.52 1.27-1.17 1.27c-.64 0-1.16-.58-1.16-1.27c0-.7.51-1.27 1.16-1.27Z';

	/**
	 * One path per name, typed by the list, so a name added there without an
	 * icon here fails the typecheck (decisions/0036).
	 */
	const PATHS: Record<TeacherResourceIconName, string> = {
		'link-variant': mdiLinkVariant,
		'file-document': mdiFileDocument,
		'book-open-variant': mdiBookOpenVariant,
		'google-drive': mdiGoogleDrive,
		table: mdiTable,
		'form-select': mdiFormSelect,
		video: mdiVideo,
		youtube: mdiYoutube,
		calendar: mdiCalendar,
		headset: mdiHeadset,
		discord: mdiDiscord,
		map: mdiMap,
		radar: mdiRadar,
		airplane: mdiAirplane,
		school: mdiSchool,
		'clipboard-text': mdiClipboardText,
		web: mdiWeb,
		'help-circle': mdiHelpCircle
	};

	// The CMS reader has already turned an unknown name into the link icon.
</script>

<Icon path={PATHS[name]} class={className} />
