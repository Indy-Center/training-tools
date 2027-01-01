/**
 * What `/waitlist` and the request page ask before assigning the VATUSA
 * written course or marking it passed by hand, so both say the same thing.
 */
export function vatusaConfirm(
	step: 'assignVatusa' | 'completeVatusa',
	row: { name: string; exam: string | null }
): { title: string; message: string; confirmLabel: string } {
	return step === 'assignVatusa'
		? {
				title: `Assign the VATUSA ${row.exam} course to ${row.name}?`,
				message: '',
				confirmLabel: `Assign ${row.exam}`
			}
		: {
				title: `Manually mark the VATUSA ${row.exam} course as passed for ${row.name}?`,
				message: '',
				confirmLabel: 'Mark passed'
			};
}
