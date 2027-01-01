// The plain facts TaskRows draws, and the rules it draws them by.

/** Where to read about a task: a place in a source, linked when it has an `https:` address. */
export type TaskCitation = {
	/** The source's name, shown before `text`. */
	source?: string | null;
	/** The place in it, or its title: "Chapter 2". */
	text: string;
	/** Where it is read. Only an `https:` address is linked; any other is shown as text. */
	url?: string | null;
};

/** A task, in a row of its own. */
export type TaskRow = {
	kind: 'task';
	/** The row's id, unique on the page, to link and scroll to. */
	id: string;
	/** The task's number: "2.1.3". */
	number: string;
	/** What the task is called. */
	name: string;
	/** Whether it can be left out. Shown as a badge; required has none. */
	optional?: boolean;
	/** The Know line. Not shown when it has no text. */
	knowledge?: string | null;
	/** The Do line. Not shown when it has no text. */
	skill?: string | null;
	/** The Read line. Not shown when none has any text. */
	citations?: TaskCitation[] | null;
	/** Plain text for teachers only: pass it only to readers allowed to see it. */
	teacherNotes?: string | null;
};

/** A task with no statements of its own, standing over the tasks after it: a number and a name. */
export type TaskHeading = {
	kind: 'heading';
	/** The row's id, unique on the page. */
	id: string;
	/** Its number: "2.1". */
	number: string;
	/** What it is called. */
	name: string;
};

/** An area of tasks, which folds. */
export type TaskArea = {
	/** The area's number: "2". Unique in the list: its fold is remembered by it. */
	number: string;
	/** What the area is called. */
	name?: string | null;
	/** The text at the end of its line: "3 of 12 graded". How many tasks it has by default. */
	count?: string | null;
	/** Its tasks and headings, in order. */
	rows: (TaskRow | TaskHeading)[];
};

/** Whether a line has anything to show: not missing, empty, or only spaces. */
export function hasText(text: string | null | undefined): text is string {
	return typeof text === 'string' && text.trim() !== '';
}

/** What an area's line says at its end: the app's own text, else its number of tasks. */
export function areaCount({ count, rows }: TaskArea): string {
	if (hasText(count)) return count;
	const tasks = rows.filter((row) => row.kind === 'task').length;
	return `${tasks} ${tasks === 1 ? 'task' : 'tasks'}`;
}

/** A citation as it reads: the source, then the place in it. */
export function citationText({ source, text }: TaskCitation): string {
	return [source, text].filter(hasText).join(' · ');
}

/** The citations with any text to show; none means no Read line. */
export function shownCitations(citations: TaskCitation[] | null | undefined): TaskCitation[] {
	return (citations ?? []).filter((citation) => hasText(citationText(citation)));
}

/** Whether a citation's address is drawn as a link: only an absolute `https:` one is. */
export function isLinkable(url: string | null | undefined): url is string {
	if (!hasText(url)) return false;
	try {
		return new URL(url).protocol === 'https:';
	} catch {
		return false;
	}
}

/** The number of the area holding the row with this id, if it is one of the list's. */
export function areaHolding(areas: TaskArea[], id: string): string | undefined {
	return areas.find((area) => area.rows.some((row) => row.id === id))?.number;
}

/** The id an address's hash names, decoded where it can be. */
export function idFromHash(hash: string): string {
	const id = hash.slice(1);
	try {
		return decodeURIComponent(id);
	} catch {
		return id;
	}
}

type Place = { origin: string; pathname: string };

/** Whether a link goes to an id on the page it is on. */
export function isSamePageLink(link: Place & { hash: string }, here: Place): boolean {
	return link.hash !== '' && link.origin === here.origin && link.pathname === here.pathname;
}

/** Whether an area is open, given the numbers of those folded. Every area starts open. */
export function isOpen(folded: Set<string>, number: string): boolean {
	return !folded.has(number);
}

/** Opens or folds an area, by its number. */
export function setOpen(folded: Set<string>, number: string, open: boolean): void {
	if (open) folded.delete(number);
	else folded.add(number);
}

// The two columns every row shares, lined up down the whole list: the number and the labels,
// then the text. An area's line shares their edges. Colours are Centerline roles, light and dark.
const edges = 'px-4 @2xl:px-6';

/** The classes TaskRows' parts carry. */
export const TASK_ROWS_CLASSES = {
	box: '@container space-y-4 text-foreground-soft',
	area: 'group/area overflow-hidden rounded-lg border border-border bg-card',
	summary: `flex min-h-11 cursor-pointer list-none flex-wrap items-baseline gap-x-3 gap-y-1 py-4 ${edges} [&::-webkit-details-marker]:hidden focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring`,
	chevron: 'inline-flex self-center text-muted-foreground',
	count: 'ml-auto text-sm text-muted-foreground',
	rows: 'divide-y divide-border border-t border-border',
	columns: `grid grid-cols-[4rem_minmax(0,1fr)] gap-x-4 gap-y-2 ${edges}`,
	heading: 'bg-background py-3 text-sm font-bold text-foreground',
	number: 'text-right font-mono text-sm font-normal whitespace-nowrap text-muted-foreground',
	label: 'pt-1 text-right text-xs font-bold tracking-wider text-muted-foreground uppercase',
	// The notes and controls take both columns where the list is narrow.
	wide: 'col-span-full min-w-0 @sm:col-[2]',
	// Each link is a 44px target. The margins take back the room that adds, down to the gap, so
	// a line of them is as tall as the text.
	citations: '-mt-3 -mb-2 flex min-w-0 flex-wrap gap-x-4 text-sm',
	citation: 'flex min-h-11 min-w-0 items-center wrap-anywhere',
	link: 'flex min-h-11 min-w-11 items-center'
} as const;
