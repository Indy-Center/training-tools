import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const routes = __dirname;

function files(dir: string, name: string): string[] {
	return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) return files(path, name);
		return entry.name === name ? [path] : [];
	});
}

const pages = files(routes, '+page.svelte');

describe('page titles', () => {
	it('finds the pages', () => {
		expect(pages.length).toBeGreaterThan(5);
	});

	it.each(pages.map((path) => [relative(routes, path), path]))(
		'%s has one head with one title ending "| Training | Indy Center"',
		(_name, path) => {
			const source = readFileSync(path, 'utf8');
			expect(source.match(/<svelte:head>/g)).toHaveLength(1);
			const titles = [...source.matchAll(/<title>([^<]*)<\/title>/g)].map((m) => m[1]);
			expect(titles).toHaveLength(1);
			const title = titles[0];
			if (relative(routes, path) === '+page.svelte') {
				expect(title).toBe('Training | Indy Center');
			} else {
				expect(title).toMatch(/\S \| Training \| Indy Center$/);
			}
		}
	);

	it('leaves the title to each page: the layout sets none', () => {
		expect(readFileSync(join(routes, '+layout.svelte'), 'utf8')).not.toContain('<title>');
	});
});
