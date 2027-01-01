import type { Crumb } from '@indy-center/centerline-svelte';

/** The student's side: where Your training and its records list are. */
const YOUR_TRAINING: Crumb = { href: '/', label: 'Your training' };
const TRAINING_RECORDS: Crumb = { href: '/records', label: 'Training records' };

/** `/records/[id]`: a record no gradesheet filed, by VATUSA's id and what it is called. */
export function recordTrail(id: string, name: string): Crumb[] {
	return [
		YOUR_TRAINING,
		TRAINING_RECORDS,
		{ href: `/records/${encodeURIComponent(id)}`, label: name }
	];
}

/** `/enroll/tier-2`, reached from the student's home. */
export const TIER_2_TRAIL: Crumb[] = [
	YOUR_TRAINING,
	{ href: '/enroll/tier-2', label: 'Tier 2 Center' }
];
