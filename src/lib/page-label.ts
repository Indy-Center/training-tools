/**
 * What a pager says beside its page buttons: "Page 2 of 3". Nothing for one
 * page or none, as the pager itself draws nothing then. A page past the end
 * reads as the last, as the lists show it.
 */
export function pageLabel(page: number, pageCount: number): string | undefined {
	if (pageCount <= 1) return undefined;
	return `Page ${Math.min(Math.max(page, 1), pageCount)} of ${pageCount}`;
}
