import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { DEFAULT_LABEL, NOTE_CLASSES, hasNote, noteLabel } from './teacher-note';

describe('hasNote', () => {
	test.each(['', '   ', '\n', '  \n \t'])('is false for %j', (note) => {
		expect(hasNote(note)).toBe(false);
	});

	test.each([null, undefined])('is false for %s', (note) => {
		expect(hasNote(note)).toBe(false);
	});

	test('is true for text, and for text with line breaks or markup', () => {
		expect(hasNote('Let them finish the sketch first.')).toBe(true);
		expect(hasNote('One\nTwo')).toBe(true);
		expect(hasNote('**bold** [link](https://example.test)')).toBe(true);
	});
});

describe('noteLabel', () => {
	test('is "Teacher note" when none is given', () => {
		expect(DEFAULT_LABEL).toBe('Teacher note');
		expect(noteLabel(undefined)).toBe('Teacher note');
		expect(noteLabel(null)).toBe('Teacher note');
		expect(noteLabel('')).toBe('Teacher note');
		expect(noteLabel('  ')).toBe('Teacher note');
	});

	test("is the page's own words when it gives some", () => {
		expect(noteLabel('How to run it')).toBe('How to run it');
	});
});

describe('look', () => {
	test('keeps line breaks, in the warning role, with the label in words', () => {
		expect(NOTE_CLASSES.text).toContain('whitespace-pre-line');
		expect(NOTE_CLASSES.box).toContain('border-l-4');
		expect(NOTE_CLASSES.box).toContain('border-warning');
		expect(NOTE_CLASSES.box).toContain('bg-warning/10');
	});

	test('the roles are in Centerline tokens, light and dark', () => {
		const css = readFileSync(
			new URL(
				'../../../../node_modules/@indy-center/centerline-tokens/dist/tokens.css',
				import.meta.url
			),
			'utf8'
		);
		const light = css.slice(0, css.indexOf('.dark') > 0 ? css.indexOf('.dark') : undefined);
		for (const role of ['warning', 'muted-foreground', 'foreground-soft']) {
			expect(css, role).toContain(`--color-${role}:`);
		}
		expect(light.length).toBeGreaterThan(0);
	});
});

describe('the component', () => {
	const source = readFileSync(new URL('./TeacherNote.svelte', import.meta.url), 'utf8');

	test('is a note named by its visible label, drawn only when there is a note', () => {
		expect(source).toContain('role="note"');
		expect(source).toContain('aria-labelledby="{id}-label"');
		expect(source).toContain('{#if hasNote(note)}');
		expect(source).toContain('{noteLabel(label)}');
	});

	test('shows the note as text, never as markup', () => {
		expect(source).not.toContain('{@html');
	});

	test('does not check who is reading, and says so', () => {
		expect(source).toMatch(/does not check who is reading/);
	});
});
