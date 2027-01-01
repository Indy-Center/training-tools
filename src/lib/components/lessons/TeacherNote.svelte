<script lang="ts">
	// A note only teachers see. It does not check who is reading: callers pass a note only to
	// readers allowed to see it (teachers), and pass it as it comes: an empty note draws nothing.
	import type { HTMLAttributes } from 'svelte/elements';
	import { NOTE_CLASSES, hasNote, noteLabel } from './teacher-note';

	type Props = HTMLAttributes<HTMLDivElement> & {
		/** The note's plain text; line breaks are kept, markup shows as typed. */
		note?: string | null;
		/** The words that name the note. Default "Teacher note". */
		label?: string;
	};

	let { note, label, class: className, ...rest }: Props = $props();

	const id = $props.id();
</script>

{#if hasNote(note)}
	<div role="note" aria-labelledby="{id}-label" {...rest} class={[NOTE_CLASSES.box, className]}>
		<span id="{id}-label" class={NOTE_CLASSES.label}>{noteLabel(label)}</span>
		<p class={NOTE_CLASSES.text}>{note}</p>
	</div>
{/if}
