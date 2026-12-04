/**
 * A lesson's result as every page, notice and VATUSA record words it: the one
 * place a result gets its label and its badge. Nothing here decides a result;
 * `$lib/passing` does.
 */
import type { BadgeVariant } from '@indy-center/centerline-svelte';
import type { LessonResult, PlanStanding } from '$lib/passing';

/** A result or standing as a Centerline `Badge`: its text and its colour. */
export type ResultBadge = { label: string; variant: BadgeVariant };

/**
 * Each result's label, and its badge's colour. Incomplete takes not passed's
 * colour: `Badge` has colours, not levels, so there is no warning one to take.
 * A repeat that falls short of a plan already passed has a label and no badge.
 */
export const LESSON_RESULT: Record<LessonResult, { label: string; variant: BadgeVariant | null }> =
	{
		passed: { label: 'Passed', variant: 'green' },
		'not-passed': { label: 'Not passed', variant: 'orange' },
		incomplete: { label: 'Incomplete', variant: 'orange' },
		neutral: { label: 'Already passed', variant: null }
	};

const each = <K extends string, V>(keys: readonly K[], of: (key: K) => V) =>
	Object.fromEntries(keys.map((key) => [key, of(key)])) as Record<K, V>;

const RESULTS = Object.keys(LESSON_RESULT) as LessonResult[];

/** Each result as a heading or a line of its own names it: "Not passed". */
export const RESULT_LABELS: Record<LessonResult, string> = each(
	RESULTS,
	(result) => LESSON_RESULT[result].label
);

/** Each result as a sentence names it: "not passed". */
export const RESULT_WORDS: Record<LessonResult, string> = each(RESULTS, (result) =>
	LESSON_RESULT[result].label.toLowerCase()
);

/** Each result as a badge in a list of lessons; none for a repeat short of a plan already passed. */
export const RESULT_BADGE: Record<LessonResult, ResultBadge | null> = each(RESULTS, (result) => {
	const { label, variant } = LESSON_RESULT[result];
	return variant === null ? null : { label, variant };
});

/**
 * Where a student stands on a lesson plan, as its badge: its latest lesson's
 * result, a repeat short of a pass standing on that pass, or credited, or not
 * started.
 */
export const STANDING_BADGE: Record<PlanStanding, ResultBadge> = {
	credited: { label: 'Credit', variant: 'gray' },
	passed: RESULT_BADGE.passed!,
	neutral: RESULT_BADGE.passed!,
	'not-passed': RESULT_BADGE['not-passed']!,
	incomplete: RESULT_BADGE.incomplete!,
	'not-started': { label: 'Not started', variant: 'gray' }
};
