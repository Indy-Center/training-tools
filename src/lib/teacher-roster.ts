/**
 * How the teacher roster (`/teachers`) says each teacher's slots, levels,
 * initials and roles. Pure, so the words and colours are testable without
 * rendering the page.
 */
import {
	QUALIFICATION_LEVEL_LABELS,
	QUALIFICATION_LEVEL_SHORT,
	slotsTone,
	type QualificationLevel,
	type SlotSummary,
	type SlotsTone,
	type TeacherStatus
} from './teachers';

/** The Centerline `Badge` colours the roster uses. */
export type RosterBadgeVariant = 'yellow' | 'sky' | 'green' | 'red' | 'orange' | 'gray';

const TONE_VARIANT: Record<Exclude<SlotsTone, 'closed'>, RosterBadgeVariant> = {
	room: 'yellow',
	full: 'green',
	over: 'red',
	unset: 'gray'
};

/**
 * A teacher's Students / Slots pill: `{in training} / {slots}`, coloured by
 * `slotsTone` (grey at 0 / 0), with words for screen readers. On LOA the count doesn't matter
 * here (students left with a teacher on LOA are flagged elsewhere), so the
 * pill says "LOA" alone.
 */
export function slotsPill(
	slots: Pick<SlotSummary, 'total' | 'used'>,
	status: TeacherStatus
): { variant: RosterBadgeVariant; text: string; words: string | null } {
	const tone = slotsTone(slots, status);
	if (tone === 'closed') return { variant: 'orange', text: 'LOA', words: null };

	const { total, used } = slots;
	const words =
		total === null
			? 'Not set'
			: used === total
				? 'Full'
				: used > total
					? `Over by ${used - total}`
					: `${total - used} open`;
	// 0 / 0 is full, but nothing to call out: neutral rather than full's green.
	const variant = total === 0 && used === 0 ? 'gray' : TONE_VARIANT[tone];
	return { variant, text: `${used} / ${total ?? '—'}`, words };
}

const LEVEL_VARIANT: Record<QualificationLevel, RosterBadgeVariant> = {
	training: 'yellow',
	teacher: 'sky',
	evaluator: 'green'
};

/** A level's badge: its short form, its full name, and its colour; no level is a dash and no badge. */
export function levelBadge(level: QualificationLevel | null): {
	short: string;
	label: string;
	variant: RosterBadgeVariant | null;
} {
	if (!level) return { short: '–', label: QUALIFICATION_LEVEL_LABELS.none, variant: null };
	return {
		short: QUALIFICATION_LEVEL_SHORT[level],
		label: QUALIFICATION_LEVEL_LABELS[level],
		variant: LEVEL_VARIANT[level]
	};
}

/** The roster's legend, weakest level first. */
export const LEVEL_LEGEND = (['training', 'teacher', 'evaluator'] as const).map(levelBadge);

/** A teacher's initials chip: the pair, or a dash, and what a screen reader hears. */
export function initialsChip(initials: string | null): { shown: string; hidden: string } {
	return initials
		? { shown: initials, hidden: ', operating initials' }
		: { shown: '—', hidden: 'No initials' };
}

const ROLE_WORDS: Record<string, string> = { INS: 'Instructor', MTR: 'Mentor' };

/** A teacher's roles in words: "Mentor", "Instructor", "Instructor and Mentor". */
export function roleWords(roles: readonly string[]): string {
	return Object.keys(ROLE_WORDS)
		.filter((role) => roles.includes(role))
		.map((role) => ROLE_WORDS[role])
		.join(' and ');
}

const STRONGEST_FIRST = ['evaluator', 'teacher', 'training'] as const;

/**
 * Each level a teacher holds, strongest first, with its courses in the order
 * given (the catalogue's). Levels they hold on nothing are left out.
 */
export function levelsHeld(
	levels: Readonly<Record<string, QualificationLevel | null>>
): { level: QualificationLevel; label: string; codes: string[] }[] {
	return STRONGEST_FIRST.map((level) => ({
		level,
		label: QUALIFICATION_LEVEL_LABELS[level],
		codes: Object.entries(levels)
			.filter(([, held]) => held === level)
			.map(([code]) => code)
	})).filter((held) => held.codes.length > 0);
}
