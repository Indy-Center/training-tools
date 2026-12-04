/**
 * A gradesheet as VATUSA's CTRS takes it: the progress worked out from its
 * grades, its notes, the record's fields, and whether the notes fit. Plain
 * functions over a gradesheet; nothing here calls VATUSA
 * (`$lib/server/vatusa-records.ts` does).
 */
import { OTS_RECOMMENDED, type TrainingRecord } from '$lib/ctrs';
import {
	shownLines,
	type Gradesheet,
	type GradesheetLine,
	type GradesheetOutlineItem,
	type GradesheetPoint
} from '$lib/db/schema/gradesheets';
import { REASON_LABELS, isGrade } from '$lib/grading';

/** What VATUSA's notes column holds, in bytes; it cuts anything longer without saying so. */
export const NOTES_LIMIT_BYTES = 65_535;

/** Where a gradesheet is read, which its CTRS record carries and a retry searches for. */
export function gradesheetLink(id: string): string {
	return `https://training.flyindycenter.com/gradesheets/${encodeURIComponent(id)}`;
}

/**
 * VATUSA's progress, 1 to 5: the mean number of the graded tasks, not
 * observed left out, stretched from the scale's lowest and highest numbers to
 * 1 and 5, a half rounded up. Null, so left out of the record, when nothing
 * was graded.
 *
 * Also null where there is nothing to work it out from: no grade has a
 * number, or the scale has fewer than two different numbers. A grade with no
 * number is left out of the mean.
 */
export function vatusaProgress(
	lines: readonly Pick<GradesheetLine, 'mark'>[],
	scale: readonly Pick<GradesheetPoint, 'number'>[]
): number | null {
	const numbers = scale.flatMap((point) => (point.number === null ? [] : [point.number]));
	const lowest = Math.min(...numbers);
	const highest = Math.max(...numbers);
	if (numbers.length === 0 || lowest === highest) return null;

	const graded = lines.flatMap(({ mark }) =>
		isGrade(mark) && mark.number !== null ? [mark.number] : []
	);
	if (graded.length === 0) return null;

	// 1 + 4 × (mean − lowest) ÷ (highest − lowest), kept as one fraction so
	// that a half is exactly a half when it is rounded.
	const sum = graded.reduce((total, number) => total + number, 0);
	const above = 4 * (sum - graded.length * lowest);
	const span = graded.length * (highest - lowest);
	const progress = 1 + Math.floor((2 * above + span) / (2 * span));
	return Math.min(5, Math.max(1, progress));
}

/** Typed text as HTML with no newlines: what would read as a tag escaped, each line break a `<br>`. */
function escaped(text: string): string {
	return text
		.trim()
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/\s*(?:\r\n?|[\n\v\f\x85\u{2028}\u{2029}])\s*/gu, '<br>');
}

function outlineList(items: readonly GradesheetOutlineItem[]): string {
	if (items.length === 0) return '';
	const rows = items.map((item) => `<li>${escaped(item.title)}${outlineList(item.items)}</li>`);
	return `<ul>${rows.join('')}</ul>`;
}

/** A lesson's result, in the gradesheet page's words. */
export const RESULT_LABELS: Record<Gradesheet['result'], string> = {
	passed: 'Passed',
	'not-passed': 'Not passed',
	incomplete: 'Incomplete',
	neutral: 'Already passed'
};

/** What `gradesheetNotes` reads of a gradesheet. */
export type NotesSheet = Pick<
	Gradesheet,
	| 'id'
	| 'planCode'
	| 'planTitle'
	| 'result'
	| 'scenarioName'
	| 'difficulty'
	| 'generalComments'
	| 'outline'
	| 'lines'
	| 'nextPlanCode'
	| 'nextPlanTitle'
>;

/**
 * A gradesheet as its CTRS record's notes: HTML in the tags VATUSA keeps
 * (`p`, `b`, `br`, `ul`, `li`, `a`), with no newlines. In order: the lesson
 * plan, the result, the scenario and its difficulty; the general comments;
 * the outline's titles; each grade, as the task's number and name, the grade,
 * the reason in brackets and the comment; the tasks not observed, under "Not
 * observed"; the next lesson plan, after "Next"; the gradesheet's link. A
 * part with nothing in it is left out. No times. Everything typed, or copied
 * from the edition, is escaped. Never trimmed: `notesTooLongBy` says whether
 * it fits.
 */
export function gradesheetNotes(sheet: NotesSheet): string {
	const head = [
		`<b>${escaped(`${sheet.planCode} ${sheet.planTitle}`)}</b>`,
		RESULT_LABELS[sheet.result]
	];
	if (sheet.scenarioName) {
		head.push(escaped([sheet.scenarioName, sheet.difficulty].filter(Boolean).join(', ')));
	}
	const parts = [`<p>${head.join('<br>')}</p>`];

	const comments = escaped(sheet.generalComments);
	if (comments) parts.push(`<p>${comments}</p>`);

	parts.push(outlineList(sheet.outline));

	const task = (line: GradesheetLine) => escaped(`${line.number} ${line.name}`);
	// A repeat's hidden lines (tasks met in an earlier lesson) are not sent.
	const lines = shownLines(sheet.lines);
	const graded = lines.flatMap((line) => {
		if (!isGrade(line.mark)) return [];
		const grade = [line.mark.number, line.mark.label].filter((part) => part !== null).join(' ');
		const rest = [
			line.reason ? `[${REASON_LABELS[line.reason]}]` : '',
			escaped(line.comment)
		].filter(Boolean);
		return [`<li>${[`${task(line)}: ${escaped(grade)}`, ...rest].join(' ')}</li>`];
	});
	if (graded.length > 0) parts.push(`<ul>${graded.join('')}</ul>`);

	const unobserved = lines.flatMap((line) => {
		if (isGrade(line.mark)) return [];
		const comment = escaped(line.comment);
		return [`<li>${task(line)}${comment ? `: ${comment}` : ''}</li>`];
	});
	if (unobserved.length > 0) {
		parts.push(`<p><b>Not observed</b></p><ul>${unobserved.join('')}</ul>`);
	}

	if (sheet.nextPlanCode !== null) {
		const next = [sheet.nextPlanCode, sheet.nextPlanTitle].filter(Boolean).join(' ');
		parts.push(`<p><b>Next</b>: ${escaped(next)}</p>`);
	}

	const link = gradesheetLink(sheet.id);
	parts.push(`<p><a href="${link}">${link}</a></p>`);
	return parts.join('');
}

/** How many bytes VATUSA would keep notes in (UTF-8). */
export function notesBytes(notes: string): number {
	return new TextEncoder().encode(notes).length;
}

/** How many bytes over VATUSA's limit the notes are; 0 when they fit. */
export function notesTooLongBy(notes: string): number {
	return Math.max(0, notesBytes(notes) - NOTES_LIMIT_BYTES);
}

/** What Finish says when it refuses a gradesheet whose notes are `over` bytes too long. */
export function tooLongMessage(over: number): string {
	return `This is too long for VATUSA by about ${over.toLocaleString('en-US')} characters. Shorten the comments.`;
}

const LOCATIONS: Record<Gradesheet['location'], TrainingRecord['location']> = {
	classroom: 0,
	live: 1,
	sweatbox: 2
};

const two = (n: number) => String(n).padStart(2, '0');

/** What `gradesheetRecord` reads of a gradesheet. */
export type RecordSheet = NotesSheet &
	Pick<
		Gradesheet,
		| 'cid'
		| 'teacherCid'
		| 'startedAt'
		| 'durationMinutes'
		| 'position'
		| 'location'
		| 'scale'
		| 'endsCourse'
	>;

/** A gradesheet's CTRS record, ready for `fileTrainingRecord`, and whether VATUSA can hold it. */
export type GradesheetRecord = {
	studentCid: string;
	/** Its teacher, who taught and filed it. */
	instructorCid: string;
	record: TrainingRecord;
	/** The notes' size in bytes. */
	bytes: number;
	/** How far over VATUSA's limit the notes are, in bytes. Over 0, the record must not be sent. */
	tooLongBy: number;
};

/**
 * The CTRS record a gradesheet is filed as: its teacher as instructor, the
 * lesson's start in Zulu, its position and duration, where it was taught (0
 * classroom, 1 live, 2 sweatbox), `ots_status` 3 when it recommended the
 * student for the rating exam and otherwise 0, the progress
 * (`vatusaProgress`, sent as `score`, left out when null) and the notes
 * (`gradesheetNotes`), whole.
 */
export function gradesheetRecord(sheet: RecordSheet): GradesheetRecord {
	const iso = sheet.startedAt.toISOString();
	const notes = gradesheetNotes(sheet);
	return {
		studentCid: sheet.cid,
		instructorCid: sheet.teacherCid,
		record: {
			sessionDate: `${iso.slice(0, 10)} ${iso.slice(11, 16)}`,
			position: sheet.position,
			duration: `${two(Math.floor(sheet.durationMinutes / 60))}:${two(sheet.durationMinutes % 60)}`,
			location: LOCATIONS[sheet.location],
			otsStatus: sheet.endsCourse === 'rating-exam' ? OTS_RECOMMENDED : 0,
			score: vatusaProgress(shownLines(sheet.lines), sheet.scale),
			notes
		},
		bytes: notesBytes(notes),
		tooLongBy: notesTooLongBy(notes)
	};
}
