/**
 * A CTRS record's notes, made safe to show as HTML. VATUSA keeps notes as HTML
 * (its HTML Purifier keeps `div b strong i em u a ul ol li p br span img`);
 * this keeps those tags with no attributes, but a link's web or mail address,
 * which gets `rel="noopener"`. Images are dropped, so none is loaded. Every
 * other tag goes and its words stay, but for `script`, `style` and the like,
 * which go whole. What it gives back is balanced: it closes whatever it opens
 * and drops a close tag with nothing open, so it can't break the page it sits
 * in.
 */

const KEPT = new Set(['div', 'b', 'strong', 'i', 'em', 'u', 'a', 'ul', 'ol', 'li', 'p', 'span']);
const VOID_KEPT = new Set(['br']);
/** Dropped with everything inside them. */
const DROPPED_WHOLE = [
	'script',
	'style',
	'template',
	'iframe',
	'object',
	'noscript',
	'textarea',
	'title',
	'svg',
	'math'
];

const ENTITY = /^&(#\d{1,7}|#x[0-9a-f]{1,6}|[a-z][a-z0-9]{1,31});/i;

/** The notes as HTML that keeps only VATUSA's own tags; `''` for none. */
export function cleanCtrsNotes(notes: string | null): string {
	if (!notes) return '';

	let html = notes.replace(/<!--[\s\S]*?(-->|$)/g, '');
	for (const tag of DROPPED_WHOLE) {
		html = html.replace(new RegExp(`<${tag}\\b[\\s\\S]*?(</${tag}\\s*>|$)`, 'gi'), '');
	}

	const out: string[] = [];
	const open: string[] = [];
	const tagPattern = /<(\/?)([a-z][a-z0-9]*)\b((?:[^>"']|"[^"]*"|'[^']*')*)>/gi;
	let at = 0;
	for (let match = tagPattern.exec(html); match; match = tagPattern.exec(html)) {
		out.push(text(html.slice(at, match.index)));
		at = match.index + match[0].length;

		const closing = match[1] === '/';
		const name = match[2].toLowerCase();
		if (VOID_KEPT.has(name)) {
			if (!closing) out.push(`<${name}>`);
		} else if (KEPT.has(name)) {
			if (closing) {
				const index = open.lastIndexOf(name);
				if (index >= 0) {
					while (open.length > index) out.push(`</${open.pop()}>`);
				}
			} else {
				// A link with no web or mail address is dropped, its words kept.
				const tag = name === 'a' ? link(match[3]) : `<${name}>`;
				if (tag) {
					open.push(name);
					out.push(tag);
				}
			}
		}
	}
	// A tag left unfinished at the end (`<img src=x`) is dropped with what follows.
	const rest = html.slice(at);
	const unfinished = rest.search(/<\/?[a-z]/i);
	out.push(text(unfinished >= 0 ? rest.slice(0, unfinished) : rest));

	while (open.length) out.push(`</${open.pop()}>`);
	return out.join('');
}

/** An `<a>` with its address when it is a web or mail one; otherwise `''`. */
function link(attributes: string): string {
	const href = attributes.match(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i);
	const value = (href?.[1] ?? href?.[2] ?? href?.[3] ?? '').trim();
	if (!/^(https?:\/\/|mailto:)/i.test(value)) return '';
	return `<a href="${text(value)}" rel="noopener">`;
}

/** Text with `<`, `>` and `"` escaped, and `&` too unless it starts an entity. */
function text(value: string): string {
	let out = '';
	for (let i = 0; i < value.length; i++) {
		const char = value[i];
		if (char === '<') out += '&lt;';
		else if (char === '>') out += '&gt;';
		else if (char === '"') out += '&quot;';
		else if (char === '&') out += ENTITY.test(value.slice(i, i + 40)) ? '&' : '&amp;';
		else out += char;
	}
	return out;
}
