/** What the gradesheet page says after a correction was saved. */
export function savedNotice(name: string, cardStopped: boolean): string {
	return [
		`Saved, and ${name} has been told if they asked for Discord messages.`,
		`${name}’s next lesson doesn’t change here.`,
		cardStopped ? 'The card move waiting on this pass is stopped.' : null
	]
		.filter(Boolean)
		.join(' ');
}
