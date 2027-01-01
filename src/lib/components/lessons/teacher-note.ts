export const DEFAULT_LABEL = 'Teacher note';

/** Whether a note has anything to draw: not empty, not only spaces and line breaks. */
export function hasNote(note: string | null | undefined): note is string {
	return typeof note === 'string' && note.trim() !== '';
}

/** The words that name the note: the page's own, or "Teacher note" when it gives none. */
export function noteLabel(label: string | null | undefined): string {
	return typeof label === 'string' && label.trim() !== '' ? label : DEFAULT_LABEL;
}

/** The classes the box and its parts carry; the wash is the warning role in both schemes. */
export const NOTE_CLASSES = {
	box: 'rounded-sm border-l-4 border-warning bg-warning/10 px-4 py-3 text-sm',
	label: 'block text-xs font-bold tracking-wide text-muted-foreground uppercase',
	text: 'mt-1 whitespace-pre-line text-foreground-soft'
} as const;
