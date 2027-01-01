import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import {
	TASK_ROWS_CLASSES,
	areaCount,
	areaHolding,
	citationText,
	hasText,
	idFromHash,
	isLinkable,
	isOpen,
	isSamePageLink,
	setOpen,
	shownCitations,
	type TaskArea,
	type TaskRow
} from './task-rows';

const task = (number: string, name: string, more: Partial<TaskRow> = {}): TaskRow => ({
	kind: 'task',
	id: `task-${number}`,
	number,
	name,
	...more
});

const areas: TaskArea[] = [
	{
		number: '1',
		name: 'Reading a map',
		rows: [
			{ kind: 'heading', id: 'task-1.1', number: '1.1', name: 'Symbols' },
			task('1.1.1', 'Name each symbol'),
			task('1.1.2', 'Follow a contour', { optional: true })
		]
	},
	{ number: '2', name: 'Walking a route', rows: [task('2.1', 'Pace a leg')] }
];

describe('areaCount', () => {
	test('counts tasks, headings not counted', () => {
		expect(areaCount(areas[0])).toBe('2 tasks');
	});

	test('says "1 task" for one', () => {
		expect(areaCount(areas[1])).toBe('1 task');
	});

	test('says "0 tasks" for none, even with headings', () => {
		expect(areaCount({ number: '3', rows: [] })).toBe('0 tasks');
		expect(
			areaCount({
				number: '4',
				rows: [{ kind: 'heading', id: 'task-4.1', number: '4.1', name: 'Bearings' }]
			})
		).toBe('0 tasks');
	});

	test("is the app's own text when it gives some", () => {
		expect(areaCount({ ...areas[0], count: '1 of 2 graded' })).toBe('1 of 2 graded');
	});

	test.each([null, undefined, '', '  '])('counts the tasks when the text is %j', (count) => {
		expect(areaCount({ ...areas[0], count })).toBe('2 tasks');
	});
});

describe('hasText', () => {
	test.each([null, undefined, '', ' ', '\n', ' \t\n'])('is false for %j', (text) => {
		expect(hasText(text)).toBe(false);
	});

	test('is true for text', () => {
		expect(hasText('What each symbol stands for.')).toBe(true);
	});
});

describe('citations', () => {
	test('read as the source, then the place in it', () => {
		expect(citationText({ source: 'Field guide', text: 'Chapter 2' })).toBe(
			'Field guide · Chapter 2'
		);
		expect(citationText({ source: null, text: 'The legend card' })).toBe('The legend card');
		expect(citationText({ source: '  ', text: 'The legend card' })).toBe('The legend card');
	});

	test('with no text are left out, so a READ line of none is not drawn', () => {
		expect(shownCitations(null)).toEqual([]);
		expect(shownCitations(undefined)).toEqual([]);
		expect(shownCitations([{ source: ' ', text: ' ', url: 'https://example.test' }])).toEqual([]);
		expect(
			shownCitations([
				{ text: ' ' },
				{ source: 'Field guide', text: 'Chapter 2' },
				{ source: null, text: '' }
			])
		).toEqual([{ source: 'Field guide', text: 'Chapter 2' }]);
	});
});

describe('isLinkable', () => {
	test('is true only for an https: address', () => {
		expect(isLinkable('https://example.test/manual')).toBe(true);
		expect(isLinkable('HTTPS://example.test/manual')).toBe(true);
	});

	test.each([
		'http://example.test/manual',
		'javascript:alert(1)',
		'data:text/html,hello',
		'mailto:someone@example.test',
		'tel:+15555550100',
		'/lessons/one',
		'manual.pdf',
		'#task-1.1',
		'',
		'https//example.test',
		null,
		undefined
	])('is false for %j: it is shown as text', (url) => {
		expect(isLinkable(url)).toBe(false);
	});
});

describe('going to a task', () => {
	test('finds the area that holds a row, by its id', () => {
		expect(areaHolding(areas, 'task-2.1')).toBe('2');
		expect(areaHolding(areas, 'task-1.1')).toBe('1');
	});

	test("finds none for an id that isn't one of its rows", () => {
		expect(areaHolding(areas, 'task-9.9')).toBeUndefined();
		expect(areaHolding(areas, '')).toBeUndefined();
	});

	test('reads the id from an address hash, decoded', () => {
		expect(idFromHash('#task-2.1')).toBe('task-2.1');
		expect(idFromHash('#task%202.1')).toBe('task 2.1');
		expect(idFromHash('#100%')).toBe('100%');
		expect(idFromHash('')).toBe('');
	});

	test('follows a #id link only on the same page', () => {
		const here = { origin: 'https://training.example.test', pathname: '/lessons/one' };
		expect(isSamePageLink({ ...here, hash: '#task-2.1' }, here)).toBe(true);
		expect(isSamePageLink({ ...here, hash: '' }, here)).toBe(false);
		expect(isSamePageLink({ ...here, pathname: '/elsewhere', hash: '#task-2.1' }, here)).toBe(
			false
		);
		expect(
			isSamePageLink({ ...here, origin: 'https://other.example.test', hash: '#task-2.1' }, here)
		).toBe(false);
	});
});

describe('folds', () => {
	test('every area starts open', () => {
		const folded = new Set<string>();
		expect(isOpen(folded, '1')).toBe(true);
		expect(isOpen(folded, '2')).toBe(true);
	});

	test('folding one area leaves the others as they are, and opening it again unfolds it', () => {
		const folded = new Set<string>();
		setOpen(folded, '2', false);
		expect(isOpen(folded, '2')).toBe(false);
		expect(isOpen(folded, '1')).toBe(true);
		setOpen(folded, '2', true);
		expect(isOpen(folded, '2')).toBe(true);
	});

	test('are remembered by area number, so an area left out and brought back stays folded', () => {
		const folded = new Set<string>();
		setOpen(folded, '2', false);
		// The list is drawn again without area 2, then with it: its number is all that is kept.
		const again: TaskArea[] = [areas[0], { ...areas[1], rows: [...areas[1].rows] }];
		expect(again.map((area) => isOpen(folded, area.number))).toEqual([true, false]);
	});
});

describe('look', () => {
	test('uses only Centerline roles, which hold in light and dark', () => {
		const css = readFileSync(
			new URL(
				'../../../../node_modules/@indy-center/centerline-tokens/dist/tokens.css',
				import.meta.url
			),
			'utf8'
		);
		const roles = [
			'card',
			'border',
			'background',
			'foreground',
			'foreground-soft',
			'muted-foreground',
			'ring'
		];
		const dark = css.indexOf('[data-theme="dark"]');
		expect(dark).toBeGreaterThan(0);
		const all = Object.values(TASK_ROWS_CLASSES).join(' ');
		for (const role of roles) {
			expect(all, role).toMatch(new RegExp(`-${role}(\\s|$)`));
			expect(css.slice(0, dark), `${role}, light`).toContain(`--color-${role}:`);
			expect(css.slice(dark), `${role}, dark`).toContain(`--color-${role}:`);
		}
	});

	test('the notes and controls take both columns where the list is narrow', () => {
		expect(TASK_ROWS_CLASSES.wide).toContain('col-span-full');
		expect(TASK_ROWS_CLASSES.wide).toContain('@sm:col-[2]');
	});

	test('an area line and a READ link are 44px targets', () => {
		expect(TASK_ROWS_CLASSES.summary).toContain('min-h-11');
		expect(TASK_ROWS_CLASSES.link).toContain('min-h-11');
		expect(TASK_ROWS_CLASSES.link).toContain('min-w-11');
	});
});

describe('the component', () => {
	const source = readFileSync(new URL('./TaskRows.svelte', import.meta.url), 'utf8');
	const between = (from: string, to: string) =>
		source.slice(source.indexOf(from), source.indexOf(to, source.indexOf(from)));

	test("is drawn from Centerline's parts and the app's own TeacherNote", () => {
		expect(source).toMatch(
			/import \{[^}]*\bBadge\b[^}]*\bHeading\b[^}]*\bIcon\b[^}]*\bLink\b[^}]*\} from '@indy-center\/centerline-svelte'/
		);
		expect(source).toContain("import TeacherNote from './TeacherNote.svelte'");
		expect(source).toContain("from '@mdi/js'");
	});

	test('folds only areas: one <details> per area, none for headings or tasks', () => {
		expect(source.match(/<details\s/g)).toHaveLength(1);
		expect(between('{#each areas', '{#each area.rows')).toContain('<details');
		expect(source).toContain('isOpen(folded, area.number)');
		expect(source).toContain('setOpen(folded, area.number, open)');
		expect(source).not.toMatch(/Close all|Open all/);
	});

	test("an area's line says its count", () => {
		expect(source).toContain('{areaCount(area)}');
	});

	test('a task heading is its number and name, with no teacher note', () => {
		const heading = between("row.kind === 'heading'", '{:else}');
		expect(heading).toContain('{row.number}');
		expect(heading).toContain('{row.name}');
		expect(heading).not.toContain('TeacherNote');
		expect(heading).not.toContain('teacherNotes');
	});

	test('a task reads number and name, Know, Do, Read, its teacher note, then the controls', () => {
		const row = between('{#snippet task(', '{/snippet}');
		const order = [
			'{row.number}',
			'{row.name}',
			'>Know<',
			'>Do<',
			'>Read<',
			'<TeacherNote note={row.teacherNotes}',
			'{@render children(row)}'
		].map((part) => row.indexOf(part));
		expect(order.every((at) => at >= 0)).toBe(true);
		expect([...order].sort((a, b) => a - b)).toEqual(order);
	});

	test('only "Optional" gets a badge', () => {
		expect(source.match(/<Badge/g)).toHaveLength(1);
		expect(source).toMatch(/\{#if row\.optional\}\s*<Badge[^>]*>Optional<\/Badge>/);
		expect(source).not.toContain('Required');
	});

	test('a line with no text is not drawn', () => {
		expect(source).toContain('{#if hasText(row.knowledge)}');
		expect(source).toContain('{#if hasText(row.skill)}');
		expect(source).toContain('shownCitations(row.citations)');
		expect(source).toContain('{#if citations.length > 0}');
	});

	test('READ links are https: only, open a new tab and say so', () => {
		const read = between('>Read<', '</ul>');
		expect(read).toContain('{#if isLinkable(citation.url)}');
		expect(read).toContain('target="_blank"');
		expect(read).toContain('rel="noopener noreferrer"');
		expect(read).toContain('(opens in a new tab)');
	});

	test('scrollToTask, a same-page link and a hash change open the area first', () => {
		expect(source).toContain('export function scrollToTask(id: string)');
		expect(between('export function scrollToTask', '}')).toContain('reveal(id)');
		expect(source).toContain('<svelte:window {onclickcapture} {onhashchange} />');
		expect(between('function onclickcapture', '\n\t}')).toContain('isSamePageLink(');
		expect(between('function onhashchange', '\n\t}')).toContain('reveal(');
	});

	test('says that choosing a ContentTabs panel first is the page’s, and that it does not check who reads the notes', () => {
		expect(source).toMatch(/ContentTabs/);
		expect(source).toMatch(/does not check who is reading/);
	});

	test('draws no markup from the data, and no area statements', () => {
		expect(source).not.toContain('{@html');
		expect(source).not.toMatch(/\blead\b/);
	});
});
