/**
 * A training record as the Training records panel shows it: one of VATUSA's
 * CTRS records, or a gradesheet, which stands for its record. Built on the server
 * (`$lib/server/training-records.ts`); shared with the panel.
 */
import type { BadgeVariant } from '@indy-center/centerline-svelte';

/** A record's exam status, when it has one. */
export type ExamStatus = 'passed' | 'failed' | 'recommended';

/** Each exam status's pill: its words and colour. */
export const EXAM_PILL: Record<ExamStatus, { label: string; variant: BadgeVariant }> = {
	passed: { label: 'Exam passed', variant: 'green' },
	failed: { label: 'Exam failed', variant: 'red' },
	recommended: { label: 'Recommended for exam', variant: 'purple' }
};

export type RecordLocation = 'Classroom' | 'Live' | 'Sweatbox';

/** A gradesheet listed in the panel, standing for its VATUSA record once VATUSA holds it. */
export type RecordLesson = {
	/** The gradesheet's id: `/gradesheets/[id]`. */
	id: string;
	/** The lesson plan's code, e.g. `S-GC-3`. */
	plan: string;
	title: string;
	/** The gradesheet's result, as its badge; null for a repeat neither passed nor not passed, and a voided one. */
	result: { label: string; variant: BadgeVariant } | null;
	voided: boolean;
	/** Whether VATUSA holds its record; null when VATUSA can't be read, so it can't be told. */
	filed: boolean | null;
	/** Whether the viewer may open `/gradesheets/[id]` (`gradesheetReader()`). */
	linked: boolean;
};

export type TrainingRecordRow = {
	/** `record:<VATUSA id>`, or `gradesheet:<id>` for a gradesheet's row. */
	key: string;
	/** VATUSA's id for the record; null for a gradesheet VATUSA doesn't hold. */
	id: number | null;
	student: { cid: string; name: string };
	/** The session's day, as VATUSA files it (Zulu): `YYYY-MM-DD`. */
	day: string;
	/** The session's start, an ISO instant in Zulu. */
	at: string;
	position: string;
	exam: ExamStatus | null;
	/** Our teacher's name for the instructor's CID, otherwise "CID {n}". */
	instructor: string;
	minutes: number | null;
	location: RecordLocation | null;
	/** Progress, 1 to 5; null when not given. */
	score: number | null;
	facility: string;
	/** VATUSA's notes as HTML, cleaned (`cleanCtrsNotes`); `''` for none. */
	notes: string;
	/** The gradesheet the row is, shown as its lesson; null for any other record. */
	lesson: RecordLesson | null;
};

/**
 * What a narrowed list is narrowed to, for the line under the panel's title:
 * "On {types} positions, from {from}[ to {to}]." Days are `YYYY-MM-DD`.
 */
export type RecordsLead = { types: string[]; from: string; to: string | null };

/** VATUSA's member management page for a controller. */
export function vatusaControllerUrl(cid: string): string {
	return `https://www.vatusa.net/legacy/mgt/controller/${encodeURIComponent(cid)}`;
}

/**
 * A `YYYY-MM-DD` day as text, as Centerline's `<Time show="date">` writes one
 * ("Mon 28 Sep", with the year when it isn't `now`'s), for where a component
 * can't go: a popup's title.
 */
export function dayText(day: string, now: Date): string {
	const at = new Date(`${day}T00:00:00Z`);
	if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(at.getTime())) return day;
	const parts = Object.fromEntries(
		new Intl.DateTimeFormat('en-US', {
			timeZone: 'UTC',
			weekday: 'short',
			day: 'numeric',
			month: 'short'
		})
			.formatToParts(at)
			.map((part) => [part.type, part.value])
	);
	const text = `${parts.weekday} ${parts.day} ${parts.month}`;
	return at.getUTCFullYear() === now.getUTCFullYear() ? text : `${text} ${at.getUTCFullYear()}`;
}

/** Each part of "On {types} positions": "DEL and GND", "APP and DEP". */
export function typesText(types: string[]): string {
	return types.length > 1 ? `${types.slice(0, -1).join(', ')} and ${types.at(-1)}` : types.join('');
}
