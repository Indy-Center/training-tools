/**
 * A training session report for VATUSA's CTRS (its training records).
 *
 * Not under `$lib/server/` on purpose — the form renders the choices here, and
 * the action checks what it was sent against the same rules.
 *
 * The fields and their rules are VATUSA's, read from its public source
 * (VATUSA/api, `TrainingController::postNewRecord` and
 * `Training_records_endpoints.md`) on 2026-10-06. See research/vatusa-roster.md
 */
import { findCredential } from './certifications';
import {
	afterTrainingOptions,
	canCompleteExam,
	canCompleteTraining,
	type AfterTraining
} from './course-completion';
import { isRealDate } from './format';
import { ASSIGNED_STATUSES, isAssignedTo } from './teachers';

/**
 * Where the session happened, in the order the form lists them. The numbers are
 * VATUSA's (0 classroom, 1 live, 2 sweatbox): reorder freely, never renumber.
 */
export const SESSION_LOCATIONS = [
	{ value: 2, label: 'Sweatbox' },
	{ value: 1, label: 'Live network' },
	{ value: 0, label: 'Classroom' }
] as const;

export type SessionLocation = (typeof SESSION_LOCATIONS)[number]['value'];

/** Most sessions are on the sweatbox, so a new report starts there. */
export const DEFAULT_SESSION_LOCATION: SessionLocation = 2;

/**
 * Whether the session was a rating exam ("OTS"). The numbers are VATUSA's.
 *
 * A result is the examiner's to choose, and it moves the card: passed on to
 * audit, not passed to Needs CATP — see `ExamResult`. "Recommended" (3) is never
 * chosen: it is what the teacher's "recommend for a rating exam" tick sends —
 * see `FINISH_LABELS`.
 */
export const OTS_STATUSES = [
	{ value: 0, label: 'Not a rating exam' },
	{ value: 1, label: 'Rating exam: passed' },
	{ value: 2, label: 'Rating exam: not passed' }
] as const;

/** VATUSA's `ots_status`: 0 not a rating exam, 1 passed, 2 not passed, 3 recommended. */
export type OtsStatus = 0 | 1 | 2 | 3;
export const OTS_PASSED = 1;
export const OTS_NOT_PASSED = 2;
export const OTS_RECOMMENDED = 3;

/** What an examiner's report says of the exam, and so where the card goes. */
export type ExamResult = 'passed' | 'not-passed';
const EXAM_RESULTS: Readonly<Partial<Record<OtsStatus, ExamResult>>> = {
	[OTS_PASSED]: 'passed',
	[OTS_NOT_PASSED]: 'not-passed'
};

/** The exam result an `ots_status` records, or null when it records none. */
export function examResultOf(status: OtsStatus): ExamResult | null {
	return EXAM_RESULTS[status] ?? null;
}

/** What a result does to the card, said beside the choice and again before sending. */
export const EXAM_RESULT_DETAILS: Record<ExamResult, string> = {
	passed: 'Applies the certification and sends it to the TA to audit.',
	'not-passed': 'The TA decides what further training they get.'
};

/**
 * The tick that ends the training with this report, worded for where the
 * course goes next. Ticking it dates the card and moves it on; for a rating
 * exam it also flags the report as a recommendation.
 */
export const FINISH_LABELS: Record<
	AfterTraining,
	{ label: string; detail: (course: string) => string }
> = {
	'rating-exam': {
		label: 'Recommend for a rating exam',
		detail: () =>
			'Marks their training complete and notifies instructors the student is ready for a rating exam.'
	},
	'certification-update': {
		label: 'Mark the course complete',
		// Custom Training earns nothing of its own, so there is nothing to name.
		detail: (course) => {
			const credential = findCredential(course);
			return credential
				? `Applies the ${credential.code} ${credential.kind} and sends it to the TA to audit.`
				: 'Sends it to the TA to audit.';
		}
	}
};

/** VATUSA's own pattern for a position: `IND_GND`, `ZID_CTR`, `IND_E_APP`. */
export const POSITION_PATTERN =
	/^([A-Z0-9]{2,3})(_([A-Z0-9]{1,3}))?_(DEL|GND|TWR|APP|DEP|CTR|FSS)$/;

export const MAX_NOTES_LENGTH = 10_000;

/** A lesson number is a short code from the Facility Teacher Guide, like `A-GC-2`. */
export const MAX_LESSON_LENGTH = 20;

/** What VATUSA is sent, already in its formats. */
export type TrainingRecord = {
	/** `YYYY-MM-DD HH:MM`, Zulu. */
	sessionDate: string;
	position: string;
	/** `HH:MM`. */
	duration: string;
	location: 0 | 1 | 2;
	otsStatus: OtsStatus;
	/** The student's progress, 1 to 5, or null. VATUSA's API calls it `score`. */
	score: number | null;
	/** HTML: see `notesHtml()`. */
	notes: string;
};

/** The form's fields, as strings, so a refused form can be shown again as typed. */
export type ReportValues = {
	/** When the session started: an ISO string in UTC, as `DateTimeInput` sends it. */
	start: string;
	duration: string;
	position: string;
	location: string;
	otsStatus: string;
	/** Where the training goes if this report ends it; empty if it carries on. */
	finish: string;
	score: string;
	/** The lesson number, like `A-GC-2`. */
	lesson: string;
	notes: string;
};

/**
 * What a new form starts with. Position and duration are left for the teacher:
 * a default that is nearly right gets filed as it is. `now` is passed in so it
 * can be tested.
 */
export function blankReport(now: Date): ReportValues {
	return {
		start: new Date(Math.floor(now.getTime() / 60_000) * 60_000).toISOString(),
		duration: '',
		position: '',
		location: String(DEFAULT_SESSION_LOCATION),
		otsStatus: '0',
		finish: '',
		score: '',
		lesson: '',
		notes: ''
	};
}

type Reportable = {
	cid: string;
	course: string;
	status: string;
	teacher: string | null;
	reInstructor: string | null;
};
type Reporter = { cid: string; initials: string | null };

/**
 * Whether this teacher is the examiner on the card, at the exam stage — and so
 * the one whose report carries the result. Never the student's own teacher,
 * even if staff put them on the card by hand.
 */
export function isExaminerFor(enrollment: Reportable, teacher: Reporter): boolean {
	return canCompleteExam(enrollment, teacher);
}

/**
 * Whether this teacher may report a session with this student: they are the
 * teacher or the examiner on an open card, and it is not their own.
 */
export function canReport(enrollment: Reportable, teacher: Reporter): boolean {
	if (enrollment.cid === teacher.cid) return false;
	if (!(ASSIGNED_STATUSES as readonly string[]).includes(enrollment.status)) return false;
	return (
		isAssignedTo(enrollment.teacher, teacher) || isAssignedTo(enrollment.reInstructor, teacher)
	);
}

/** The rating-exam choices this teacher is offered: a result only from the examiner. */
export function otsChoices(examiner: boolean) {
	return examiner ? [...OTS_STATUSES] : OTS_STATUSES.filter((status) => status.value === 0);
}

/**
 * How this teacher may end the training with a report: nothing unless it is
 * theirs to end, one way for a standard course, either for Custom Training.
 */
export function finishChoices(enrollment: Reportable, teacher: Reporter): AfterTraining[] {
	return canCompleteTraining(enrollment, teacher) ? afterTrainingOptions(enrollment.course) : [];
}

const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');

/** The form as sent, as strings. Anything missing comes back empty. */
export function readReport(form: { get(name: string): unknown }): ReportValues {
	return {
		start: text(form.get('start')),
		duration: text(form.get('duration')),
		position: text(form.get('position')).toUpperCase(),
		location: text(form.get('location')),
		otsStatus: text(form.get('otsStatus')),
		finish: text(form.get('finish')),
		score: text(form.get('score')),
		lesson: text(form.get('lesson')).toUpperCase(),
		notes: text(form.get('notes'))
	};
}

/** `H:MM` or `HH:MM` to `HH:MM`, or null. VATUSA reads it as a time of day, so under 24 hours. */
function clockTime(value: string): string | null {
	const match = /^(\d{1,2}):(\d{2})$/.exec(value);
	if (!match) return null;
	const hours = Number(match[1]);
	const minutes = Number(match[2]);
	if (hours > 23 || minutes > 59) return null;
	return `${String(hours).padStart(2, '0')}:${match[2]}`;
}

/**
 * The instant an ISO date and time names, with its zone (`Z` or an offset), or
 * null for anything else: a date alone, a time alone, a day that doesn't exist.
 */
function startInstant(value: string): Date | null {
	const match =
		/^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.exec(
			value
		);
	if (!match || !isRealDate(match[1])) return null;
	if (Number(match[2]) > 23 || Number(match[3]) > 59) return null;
	const instant = new Date(value);
	return Number.isNaN(instant.getTime()) ? null : instant;
}

/**
 * What a draft keeps: the session's details, not the choices that move the
 * card (the last-session tick and the exam result), which are made at the end.
 */
export const DRAFT_FIELDS = [
	'start',
	'duration',
	'position',
	'location',
	'score',
	'lesson',
	'notes'
] as const;

export type ReportDraft = Partial<Pick<ReportValues, (typeof DRAFT_FIELDS)[number]>>;

/**
 * A draft as stored in the browser, made safe to fill the form with: only its
 * own fields, as text. A draft saved before the form took one start (a `date`
 * and a Zulu `time`) is given that start when both are valid; else they are
 * dropped and the rest kept.
 */
export function reportDraft(stored: Record<string, unknown>): ReportDraft {
	const draft: ReportDraft = {};
	for (const field of DRAFT_FIELDS) {
		if (typeof stored[field] === 'string') draft[field] = stored[field];
	}
	if (draft.start === undefined && typeof stored.date === 'string') {
		const time = typeof stored.time === 'string' ? clockTime(stored.time.trim()) : null;
		const date = stored.date.trim();
		if (isRealDate(date) && time) draft.start = `${date}T${time}:00.000Z`;
	}
	return draft;
}

/** A position the form offers: one from the CMS catalogue, or a callsign as typed. */
export type PositionOption = { callsign: string; shortName: string | null; typed: boolean };

/**
 * The positions offered for what has been typed: the catalogue's whose
 * callsign or short name holds it, ignoring case, then the text itself,
 * upper-cased, when it is a callsign VATUSA takes that the catalogue doesn't
 * list (a relief login, another facility's), so nothing VATUSA takes is refused.
 */
export function positionOptions(
	positions: readonly { callsign: string; shortName?: string | null }[],
	query: string
): PositionOption[] {
	const wanted = query.trim().toUpperCase();
	const options: PositionOption[] = positions
		.filter((position) =>
			[position.callsign, position.shortName ?? ''].some((words) =>
				words.toUpperCase().includes(wanted)
			)
		)
		.map((position) => ({
			callsign: position.callsign,
			shortName: position.shortName ?? null,
			typed: false
		}));
	if (
		POSITION_PATTERN.test(wanted) &&
		!positions.some((position) => position.callsign === wanted)
	) {
		options.push({ callsign: wanted, shortName: null, typed: true });
	}
	return options;
}

/** The form's controls a problem can belong to, in the order they come down the page. */
export const REPORT_FIELDS = [
	'start',
	'duration',
	'position',
	'location',
	'score',
	'lesson',
	'notes'
] as const;

export type ReportField = (typeof REPORT_FIELDS)[number];

/** One thing wrong with a report, and the control it belongs to: none for a choice the page didn't offer. */
export type ReportProblem = { field: ReportField | null; message: string };

/** Problems as the page lists them: down the page, then those with no control. */
export function inPageOrder(problems: readonly ReportProblem[]): ReportProblem[] {
	const place = (problem: ReportProblem) =>
		problem.field === null ? REPORT_FIELDS.length : REPORT_FIELDS.indexOf(problem.field);
	return [...problems].sort((a, b) => place(a) - place(b));
}

/**
 * Notes as VATUSA keeps them. Its own form is a rich-text editor, and it shows
 * a record's notes as HTML, where a line break typed in plain text is only a
 * space. So each block set apart by a blank line becomes a paragraph, each
 * other line break a `<br>`, and anything that would read as a tag is escaped.
 */
export function notesHtml(notes: string): string {
	const escaped = notes
		.replace(/\r\n?/g, '\n')
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;');

	return escaped
		.split(/\n{2,}/)
		.map((block) => block.trim())
		.filter(Boolean)
		.map((block) => `<p>${block.replace(/\n/g, '<br>')}</p>`)
		.join('');
}

export type ReportResult =
	| {
			ok: true;
			record: TrainingRecord;
			/** When the session started, for the day the card is dated with. */
			start: Date;
			finish: AfterTraining | null;
			/** The examiner's result, which moves the card. Null for any other report. */
			examResult: ExamResult | null;
	  }
	| { ok: false; problems: ReportProblem[] };

/**
 * Check a report against VATUSA's rules before it is sent, so the teacher
 * hears everything wrong with it at once, in our words rather than one
 * refusal at a time in VATUSA's. Each problem names the control it belongs
 * to, so the page can show it there.
 */
export function checkReport(
	values: ReportValues,
	allowed: { examiner: boolean; finish: readonly AfterTraining[] }
): ReportResult {
	const problems: ReportProblem[] = [];
	const problem = (field: ReportField | null, message: string) => problems.push({ field, message });

	const start = startInstant(values.start);
	if (!start) problem('start', 'Give the date and time it started.');

	const duration = clockTime(values.duration);
	if (!duration || duration === '00:00') {
		problem('duration', 'Give the duration as hours and minutes, like 01:30.');
	}

	if (!POSITION_PATTERN.test(values.position)) {
		problem('position', 'Give the position the way it is logged on, like IND_GND or ZID_CTR.');
	}

	const location = SESSION_LOCATIONS.find((choice) => String(choice.value) === values.location);
	if (!location) problem('location', 'Choose where the session took place.');

	// Left out of the form entirely for anyone but the examiner, so empty is "not an exam".
	const ots = otsChoices(allowed.examiner).find(
		(choice) => String(choice.value) === (values.otsStatus || '0')
	);
	if (!ots) problem(null, "Only the student's examiner can report a rating exam result.");

	const finish = allowed.finish.find((option) => option === values.finish) ?? null;
	if (values.finish !== '' && !finish) {
		problem(null, 'That is not yours to do, or it has already been done. Reload the page.');
	}

	let score: number | null = null;
	if (values.score !== '') {
		score = Number(values.score);
		if (!Number.isInteger(score) || score < 1 || score > 5) {
			problem('score', 'Progress is a whole number from 1 to 5, or left blank.');
		}
	}

	if (!values.lesson) problem('lesson', 'Give the lesson number, like A-GC-2.');
	if (values.lesson.length > MAX_LESSON_LENGTH) {
		problem('lesson', `Keep the lesson number to ${MAX_LESSON_LENGTH} characters, like A-GC-2.`);
	}

	// VATUSA's record has no field for the lesson, so it leads the notes.
	const notes = `[${values.lesson}] ${values.notes}`;

	if (!values.notes) problem('notes', 'Write some notes on the session.');
	if (notes.length > MAX_NOTES_LENGTH) {
		problem(
			'notes',
			`Keep the notes under ${MAX_NOTES_LENGTH.toLocaleString('en-US')} characters.`
		);
	}

	if (problems.length > 0 || !start || !duration || !location || !ots) {
		return { ok: false, problems };
	}

	const iso = start.toISOString();
	return {
		ok: true,
		start,
		record: {
			// VATUSA's `YYYY-MM-DD HH:MM`, Zulu.
			sessionDate: `${iso.slice(0, 10)} ${iso.slice(11, 16)}`,
			position: values.position,
			duration,
			location: location.value,
			otsStatus: finish === 'rating-exam' ? OTS_RECOMMENDED : ots.value,
			score,
			notes: notesHtml(notes)
		},
		finish,
		examResult: examResultOf(ots.value)
	};
}

/**
 * What the page asks before a report that moves the card is filed for real;
 * null for one that doesn't, which is filed without asking.
 */
export function reportConfirmation(report: {
	name: string;
	course: string;
	finish: AfterTraining | null;
	examResult: ExamResult | null;
}): { title: string; message: string; confirmLabel: string } | null {
	const { name, course, finish, examResult } = report;
	const undone = '\n\nThis cannot be undone.';
	if (finish === 'rating-exam') {
		return {
			title: `Recommend ${name} for a rating exam?`,
			message: `This files the report, marks their training complete and notifies instructors they're ready for a rating exam.${undone}`,
			confirmLabel: 'File and recommend'
		};
	}
	if (finish === 'certification-update') {
		return {
			title: `Complete the course for ${name}?`,
			message: `This files the report. ${FINISH_LABELS['certification-update'].detail(course)}${undone}`,
			confirmLabel: 'File and complete'
		};
	}
	if (examResult) {
		const said = examResult === 'passed' ? 'passed' : 'not passed';
		return {
			title: `Rating exam ${said}?`,
			message: `This files the report with the rating exam ${said} for ${name}. ${EXAM_RESULT_DETAILS[examResult]}${undone}`,
			confirmLabel: `File as ${said}`
		};
	}
	return null;
}

/** `live` sends the report for real; anything else asks VATUSA to check it and save nothing. */
export function ctrsMode(value: string | undefined): 'live' | 'test' {
	return value?.trim().toLowerCase() === 'live' ? 'live' : 'test';
}
