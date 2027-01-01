/**
 * After a page change, bring a paged list's top into view and put focus on
 * it, so a keyboard or screen-reader user starts at the first row. The list
 * is only scrolled when its top is off screen: a reader who can see it isn't
 * moved. The element needs `tabindex="-1"` to take focus.
 */
export function showListTop(list: HTMLElement | undefined | null) {
	if (!list) return;
	if (list.getBoundingClientRect().top < 0) list.scrollIntoView({ block: 'start' });
	list.focus({ preventScroll: true });
}
