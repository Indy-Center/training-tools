import { describe, expect, it } from 'vitest';
import { cleanCtrsNotes } from './ctrs-notes';

describe('cleanCtrsNotes', () => {
	it('drops a script tag and everything in it', () => {
		expect(cleanCtrsNotes('<p>Good session.</p><script>alert("x")</script>')).toBe(
			'<p>Good session.</p>'
		);
	});

	it('keeps the tags VATUSA keeps, without their attributes', () => {
		expect(
			cleanCtrsNotes(
				'<div class="x" onclick="steal()"><b>Taxi</b> <strong>a</strong> <i>b</i> <em>c</em> <u>d</u><br/><span style="color:red">e</span></div><ul><li>one</li></ul><ol><li>two</li></ol>'
			)
		).toBe(
			'<div><b>Taxi</b> <strong>a</strong> <i>b</i> <em>c</em> <u>d</u><br><span>e</span></div><ul><li>one</li></ul><ol><li>two</li></ol>'
		);
	});

	it('drops other tags but keeps their words', () => {
		expect(cleanCtrsNotes('<h1>Title</h1><table><tr><td>cell</td></tr></table><hr>')).toBe(
			'Titlecell'
		);
	});

	it('keeps a web or mail link, with rel="noopener", and drops any other', () => {
		expect(
			cleanCtrsNotes(
				'<a href="https://example.test/a?b=1&amp;c=2" target="_top">ok</a> <a href="javascript:alert(1)">bad</a> <a href="mailto:x@example.test">mail</a>'
			)
		).toBe(
			'<a href="https://example.test/a?b=1&amp;c=2" rel="noopener">ok</a> bad <a href="mailto:x@example.test" rel="noopener">mail</a>'
		);
	});

	it('loads no image', () => {
		expect(cleanCtrsNotes('<p>See <img src="https://example.test/t.png" onerror="x()"></p>')).toBe(
			'<p>See </p>'
		);
	});

	it('closes what it opens and drops a close with no open, so the page around it holds', () => {
		expect(cleanCtrsNotes('</div></div><p><b>open')).toBe('<p><b>open</b></p>');
		expect(cleanCtrsNotes('<ul><li>a</ul>')).toBe('<ul><li>a</li></ul>');
	});

	it('escapes stray brackets and quotes, and keeps entities', () => {
		expect(cleanCtrsNotes('1 < 2 & 3 > "2" &amp; &#39;ok&#39;')).toBe(
			'1 &lt; 2 &amp; 3 &gt; &quot;2&quot; &amp; &#39;ok&#39;'
		);
	});

	it('drops comments and a tag left open at the end', () => {
		expect(cleanCtrsNotes('a<!-- <script>x</script> -->b<img src=x onerror=y')).toBe('ab');
	});

	it('gives nothing for no notes', () => {
		expect(cleanCtrsNotes(null)).toBe('');
	});
});
