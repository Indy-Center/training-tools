import type { TrainingFlow } from '$lib/training-flow';

/** The views `/` draws for a member with no open request: the one list, the type taken from it. */
const NO_REQUEST_FLOWS = [
	'enroll',
	'consolidating',
	'extra-courses',
	'visiting-controller',
	'transfer-or-visit',
	'become-controller'
] as const satisfies readonly TrainingFlow[];

/** A view `/` draws for a member with no open request. */
export type NoRequestFlow = (typeof NO_REQUEST_FLOWS)[number];

/** A view for a member with no open request, rather than one of a request's. */
export function isNoRequestFlow(flow: TrainingFlow): flow is NoRequestFlow {
	return (NO_REQUEST_FLOWS as readonly TrainingFlow[]).includes(flow);
}

/**
 * Whether `/` still draws old, dark-only parts: an open request's views (or one
 * in its restore window), or the enrol form. While it does, the signed-in body
 * stays dark in both schemes, Centerline parts and all, so the page is one scheme.
 */
export function keepsOldParts({
	flow,
	offersCourse
}: {
	flow: TrainingFlow;
	/** The enrol form has a course to offer and the member's details to fill it. */
	offersCourse: boolean;
}): boolean {
	return !isNoRequestFlow(flow) || (flow === 'enroll' && offersCourse);
}

/** An optional course in the Extra courses panel: its title links to it, in a new tab. */
export type ExtraCourse = { title: string; description: string | null; url: string };

/** A panel on `/` with no open request: a view's own, or the Tier 2 offer. */
export type HomePanel = NoRequestFlow | 'tier-2';

/**
 * Which panels `/` shows with no open request, and where: `main` is what to do
 * next (two thirds from `md`), `side` the context beside it (one third), in
 * order. An empty `side` is one column.
 *
 * Anyone on the roster gets Extra courses, beside their own panel, or as the
 * main panel when it is all there is. Due Tier 2, the offer leads, and a
 * visitor's own panel moves beside it. Off the roster: their panel alone.
 */
export function homePanels({
	flow,
	tier2Due
}: {
	flow: NoRequestFlow;
	/** On the roster, holding E-RC and not Tier 2 (`isDueTier2`). */
	tier2Due: boolean;
}): { main: HomePanel; side: HomePanel[] } {
	if (flow === 'transfer-or-visit' || flow === 'become-controller') return { main: flow, side: [] };

	const tier2Leads = tier2Due && (flow === 'extra-courses' || flow === 'visiting-controller');
	const main: HomePanel = tier2Leads ? 'tier-2' : flow;
	const side: HomePanel[] = [];
	if (tier2Leads && flow === 'visiting-controller') side.push('visiting-controller');
	if (main !== 'extra-courses') side.push('extra-courses');
	return { main, side };
}

/** The consolidation bar's value in words: "12.4 of 30 hours". */
export function consolidationHoursText({
	logged,
	required
}: {
	logged: number;
	required: number;
}): string {
	return `${logged.toFixed(1)} of ${required} hours`;
}
