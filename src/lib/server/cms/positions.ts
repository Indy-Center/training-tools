import type { PositionInfo } from '@indy-center/centerline-svelte';
import type { Database } from '$lib/server/db';
import { d1Copies } from './copies';
import { CmsError, readCms, resolveCmsConfig } from './index';
import { readThroughCopy } from './read';

/** Where payload serves the courseware catalogue; also the key of its copy in D1. */
const CATALOGUE_PATH = '/api/courseware/catalogue';

/**
 * A position in the catalogue: the fields Centerline's `Position` is drawn
 * from (`PositionInfo`), a hand copy of that part of payload's contract. The
 * catalogue's other fields are dropped.
 */
export type CataloguePosition = PositionInfo;

/**
 * The catalogue's positions in use, retired ones left out. Read through the
 * copy in D1; throws `CmsError` when the CMS cannot be read and there is no
 * copy.
 *
 * None while the CMS is not configured: an unset token is a setting, not an
 * outage.
 */
export async function getCataloguePositions(
	env: Partial<Env> | undefined,
	db: Database
): Promise<CataloguePosition[]> {
	const config = resolveCmsConfig(env);
	if (!config) return [];
	const cms = { read: (path: string) => readCms(config, path) };
	const positions = await readThroughCopy(
		cms,
		d1Copies(db),
		CATALOGUE_PATH,
		parseCataloguePositions
	);
	return positions.filter((position) => !position.retired);
}

/**
 * The catalogue's positions, checked before anything uses them. One position
 * that breaks the contract refuses the whole list, as for the teacher
 * resources: a list quietly missing a position is harder to notice than none.
 * Only the fields a position is drawn from are kept, so nothing else of the
 * catalogue reaches a page.
 */
export function parseCataloguePositions(body: unknown): CataloguePosition[] {
	const rows = (body as { positions?: unknown } | null)?.positions;
	if (!Array.isArray(rows)) throw new CmsError('Catalogue: no list of positions');

	return rows.map((row: Partial<Record<keyof CataloguePosition, unknown>> | null, i) => {
		const text = (value: unknown) => typeof value === 'string' && value.trim() !== '';
		if (
			!row ||
			!text(row.id) ||
			!text(row.callsign) ||
			typeof row.name !== 'string' ||
			(row.shortName !== null && typeof row.shortName !== 'string') ||
			typeof row.radioName !== 'string' ||
			typeof row.frequency !== 'number' ||
			typeof row.retired !== 'boolean'
		) {
			throw new CmsError(`Catalogue: position ${i} breaks the contract`);
		}
		return {
			id: row.id as string,
			callsign: row.callsign as string,
			name: row.name,
			shortName: row.shortName,
			radioName: row.radioName,
			frequency: row.frequency,
			retired: row.retired
		};
	});
}
