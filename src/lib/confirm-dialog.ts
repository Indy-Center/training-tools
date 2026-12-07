/** A dialog's words: its body is `before`, then `bold` in bold, then `after`. */
export type DialogCopy = {
	title: string;
	confirmLabel: string;
	tone?: 'default' | 'danger';
	before: string;
	bold?: string;
	after?: string;
};
