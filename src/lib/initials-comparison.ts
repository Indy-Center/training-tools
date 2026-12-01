/**
 * Compares the operating initials this app kept for its teachers
 * (`teachers.initials`) with the ones identity holds, before the column is
 * dropped: afterwards identity's are the only ones, so a teacher whose pair
 * differs there, or who has none, would change or lose theirs here. Run by
 * `scripts/compare-initials.ts`; pure, so it is tested on made-up rows.
 */

/** A teacher as this app has them: every row, former teachers included. */
export type KeptInitials = { cid: string; initials: string | null; removed: boolean };

/** Identity's answer for a CID: their pair or none, no such user, or no answer. */
export type IdentityInitials = { initials: string | null } | 'unknown' | 'failed';

export type InitialsDifference = {
	cid: string;
	removed: boolean;
	/** What this app holds. Null only in `differing`, for a teacher identity gives a pair. */
	kept: string | null;
	/** What identity holds, where it answered with a user. */
	identity: string | null;
};

export type InitialsComparison = {
	teachers: number;
	/** Both hold the same pair. */
	matching: number;
	/** Both hold a pair, and they are not the same. */
	differing: InitialsDifference[];
	/** This app holds a pair for a member identity has no user for. */
	unknown: InitialsDifference[];
	/** This app holds a pair, and identity knows the member but holds none. */
	missing: InitialsDifference[];
	/** Identity holds a pair for a teacher this app has none for: they gain it. */
	gaining: InitialsDifference[];
	/** Identity has no user for them, and this app holds no pair: they lose nothing. */
	unknownWithNone: InitialsDifference[];
	/** Neither holds a pair, though identity knows them: they lose nothing. */
	noneInEither: InitialsDifference[];
	/** Identity could not be asked: nothing is known about these, so run it again. */
	failed: string[];
};

const fold = (pair: string | null) => pair?.trim().toUpperCase() || null;

export function compareInitials(
	kept: readonly KeptInitials[],
	identity: ReadonlyMap<string, IdentityInitials>
): InitialsComparison {
	const comparison: InitialsComparison = {
		teachers: kept.length,
		matching: 0,
		differing: [],
		unknown: [],
		missing: [],
		gaining: [],
		unknownWithNone: [],
		noneInEither: [],
		failed: []
	};

	for (const teacher of [...kept].sort((a, b) => a.cid.localeCompare(b.cid))) {
		const answer = identity.get(teacher.cid) ?? 'failed';
		const ours = fold(teacher.initials);
		const row = { cid: teacher.cid, removed: teacher.removed, kept: ours };

		if (answer === 'failed') {
			comparison.failed.push(teacher.cid);
		} else if (answer === 'unknown') {
			if (ours) comparison.unknown.push({ ...row, identity: null });
			else comparison.unknownWithNone.push({ ...row, identity: null });
		} else {
			const theirs = fold(answer.initials);
			if (!ours && !theirs) comparison.noneInEither.push({ ...row, identity: null });
			else if (ours === theirs) comparison.matching += 1;
			else if (ours && theirs) comparison.differing.push({ ...row, identity: theirs });
			else if (ours) comparison.missing.push({ ...row, identity: null });
			else comparison.gaining.push({ ...row, identity: theirs });
		}
	}
	return comparison;
}

/** True when the column can go with no teacher's initials changing or being lost. */
export function initialsAgree(comparison: InitialsComparison): boolean {
	const { differing, unknown, missing, failed } = comparison;
	return differing.length + unknown.length + missing.length + failed.length === 0;
}

/** The comparison as text: CIDs and pairs only, never a name. */
export function formatInitialsComparison(comparison: InitialsComparison): string {
	const who = (row: InitialsDifference) => `${row.cid}${row.removed ? ' (former teacher)' : ''}`;
	const section = (title: string, rows: readonly string[]) =>
		rows.length === 0 ? [] : ['', `${title} (${rows.length})`, ...rows.map((row) => `  ${row}`)];

	const lines = [
		`Teachers compared: ${comparison.teachers}`,
		`The same pair in both: ${comparison.matching}`,
		...section(
			'A different pair in identity',
			comparison.differing.map(
				(row) => `${who(row)}: ${row.kept} here, ${row.identity} in identity`
			)
		),
		...section(
			'Not known to identity (they have never signed in)',
			comparison.unknown.map((row) => `${who(row)}: ${row.kept} here`)
		),
		...section(
			'No initials in identity',
			comparison.missing.map((row) => `${who(row)}: ${row.kept} here`)
		),
		...section(
			'Initials in identity and none here (for information: they gain them)',
			comparison.gaining.map((row) => `${who(row)}: ${row.identity} in identity`)
		),
		...section(
			'Not known to identity, and no initials here (for information: nothing is lost)',
			comparison.unknownWithNone.map(who)
		),
		...section(
			'No initials in identity or here (for information: nothing is lost)',
			comparison.noneInEither.map(who)
		),
		...section('Identity could not be asked: run this again', comparison.failed),
		'',
		initialsAgree(comparison)
			? 'Nothing to fix: no teacher loses or changes their initials.'
			: 'Fix each teacher listed above in identity, or on their profile, before the column is dropped.'
	];
	return lines.join('\n') + '\n';
}
