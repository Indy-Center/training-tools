/**
 * What staff are warned of, not refused, when they enrol a controller in a
 * course: the requirements a student would be held to on `/` (what the course
 * asks for, `resolvePlacement()`'s next course, and consolidation hours).
 * Pure, so each warning is tested without VATSIM; the lookup is the caller's.
 */
import { canHold, findCredential } from '$lib/certifications';
import type { Consolidation } from '$lib/consolidation';
import { resolvePlacement } from '$lib/course-placement';

export const HOURS_UNKNOWN = "Their hours can't be checked right now.";

function hours(value: number): string {
	return String(Math.round(value * 10) / 10);
}

function list(items: string[]): string {
	return items.join(' and ');
}

export function enrolWarnings(input: {
	course: string;
	/** What counts as held for the next course (`ownStanding()`'s `heldForNext`). */
	held: readonly string[];
	consolidation: Consolidation;
}): string[] {
	const { course, held, consolidation } = input;
	const warnings: string[] = [];
	const credential = findCredential(course);

	if (credential) {
		if (held.includes(credential.code)) {
			warnings.push(`They already hold ${credential.code}.`);
		} else if (!canHold(credential.code, held)) {
			const missing = credential.requires
				.filter((need) =>
					typeof need === 'string' ? !held.includes(need) : !need.some((c) => held.includes(c))
				)
				.map((need) => (typeof need === 'string' ? need : need.join(' or ')));
			warnings.push(`They don't hold ${list(missing)}, which ${course} asks for.`);
		} else {
			const { options } = resolvePlacement({ held });
			if (options.length > 0 && !(options as string[]).includes(course)) {
				warnings.push(`Their next course is ${options.join(' or ')}, not ${course}.`);
			}
		}
	}

	if (consolidation.status === 'not-met') {
		warnings.push(
			`They have ${hours(consolidation.logged)} of the ${consolidation.required} consolidation hours.`
		);
	} else if (consolidation.status === 'unknown') {
		warnings.push(HOURS_UNKNOWN);
	}

	return warnings;
}
