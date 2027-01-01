import type { BadgeVariant } from '@indy-center/centerline-svelte';

/** How an open request's status reads in a list of students, and its badge colour. */
export const REQUEST_STATUS: Record<string, [label: string, variant: BadgeVariant]> = {
	waitlist: ['Waitlist', 'gray'],
	'in-training': ['In training', 'blue'],
	'rating-exam': ['Rating exam', 'purple'],
	'needs-catp': ['Needs CATP', 'orange'],
	'certification-update': ['Audit', 'yellow'],
	completed: ['Completed', 'green'],
	removed: ['Removed', 'red'],
	withdrawn: ['Withdrawn', 'gray']
};
