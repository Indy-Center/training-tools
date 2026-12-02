import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database } from '$lib/server/db';
import { testDb } from '$lib/server/test-db';
import { getCataloguePositions, parseCataloguePositions } from './positions';

const ENV = { CMS_URL: 'https://cms.example.com', TRAINING_API_TOKEN: 'made-up-token' };

/** A catalogue position as the CMS serves it, with the fields this app doesn't read. */
const position = (callsign: string, extra: Record<string, unknown> = {}) => ({
	id: `id-${callsign}`,
	callsign,
	name: `Sector ${callsign}`,
	shortName: callsign.replace('_', ' '),
	radioName: 'Made-up Radio',
	frequency: 121_900_000,
	retired: false,
	facility: { id: 'f1', name: 'Made-up Facility' },
	...extra
});

describe('parseCataloguePositions', () => {
	it('keeps the fields a position is drawn from, and drops the rest of the catalogue', () => {
		expect(
			parseCataloguePositions({ positions: [position('XXX_GND')], credentials: [], sources: [] })
		).toEqual([
			{
				id: 'id-XXX_GND',
				callsign: 'XXX_GND',
				name: 'Sector XXX_GND',
				shortName: 'XXX GND',
				radioName: 'Made-up Radio',
				frequency: 121_900_000,
				retired: false
			}
		]);
	});

	it('keeps a position with no short name', () => {
		expect(
			parseCataloguePositions({ positions: [position('XXX_TMU', { shortName: null })] })
		).toMatchObject([{ callsign: 'XXX_TMU', shortName: null }]);
	});

	it('refuses a catalogue with no list of positions, or with one position that breaks the contract', () => {
		expect(() => parseCataloguePositions({ credentials: [] })).toThrow(
			'Catalogue: no list of positions'
		);
		for (const broken of [
			{ callsign: undefined },
			{ id: 7 },
			{ frequency: '121.9' },
			{ retired: undefined },
			{ shortName: 3 }
		]) {
			expect(() =>
				parseCataloguePositions({ positions: [position('XXX_GND'), position('XXX_TWR', broken)] })
			).toThrow('Catalogue: position 1 breaks the contract');
		}
	});
});

describe('getCataloguePositions', () => {
	let db: Database;
	const cms = vi.fn<typeof fetch>();

	beforeEach(() => {
		db = testDb();
		cms.mockReset();
		vi.stubGlobal('fetch', cms);
	});
	afterEach(() => {
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	it('reads the catalogue with the training token, leaving retired positions out', async () => {
		cms.mockResolvedValue(
			Response.json({
				positions: [position('XXX_GND'), position('XXX_DEL', { retired: true })]
			})
		);

		const positions = await getCataloguePositions(ENV as Partial<Env>, db);

		expect(positions.map((p) => p.callsign)).toEqual(['XXX_GND']);
		const [url, init] = cms.mock.calls[0];
		expect(String(url)).toBe('https://cms.example.com/api/courseware/catalogue');
		expect(new Headers(init?.headers).get('authorization')).toBe('Bearer made-up-token');
	});

	it('is none, without asking, while the CMS is not set up', async () => {
		expect(await getCataloguePositions({}, db)).toEqual([]);
		expect(cms).not.toHaveBeenCalled();
	});

	it('throws when the CMS cannot be read and there is no copy', async () => {
		cms.mockResolvedValue(Response.json({ error: 'Unauthorized' }, { status: 401 }));
		await expect(getCataloguePositions(ENV as Partial<Env>, db)).rejects.toThrow(/401/);
	});
});
