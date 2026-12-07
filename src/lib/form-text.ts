/**
 * A reader of a form's text fields: the field's text, or `''` when it is
 * missing or a file.
 */
export function textOf(form: FormData): (name: string) => string {
	return (name) => {
		const value = form.get(name);
		return typeof value === 'string' ? value : '';
	};
}
