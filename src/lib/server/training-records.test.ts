import { afterEach, describe, expect, it, vi } from 'vitest';
import { teachersTable } from '$lib/db/schema/teachers';
import { rosterMembersTable } from '$lib/db/schema/roster';
import { testDb } from '$lib/server/test-db';
import { fakeVatusaRecords } from '$lib/testing/vatusa';
import { rosterMember } from '$lib/testing/seed';
import type { TrainingRecordRow } from '$lib/training-records';
import { fakeCache } from '$lib/testing/cache';
import { narrowToRequest, readRecordsPanel, readTeacherRecordsPanel } from './training-records';

afterEach(() => vi.unstubAllGlobals());

const STUDENT = '1000300';
const TAUGHT_BY = '1000310';
const ENV = { VATUSA_API_KEY: 'made-up-key' };
const NOW = new Date('2026-11-20T18:00:00Z');

async function read(seeded: Parameters<typeof fakeVatusaRecords>[0], options = {}) {
	const db = testDb();
	await db
		.insert(rosterMembersTable)
		.values([
			rosterMember({ cid: STUDENT, firstName: 'Ola', lastName: 'Fern' }),
			rosterMember({ cid: TAUGHT_BY, firstName: 'Kit', lastName: 'Marsh' })
		]);
	await db.insert(teachersTable).values({ cid: TAUGHT_BY, roles: ['MTR'] });
	const ctrs = fakeVatusaRecords(seeded);
	vi.stubGlobal('fetch', ctrs.fetch);
	const panel = await readRecordsPanel(db, ENV, STUDENT, {
		otherFacilities: true,
		now: NOW,
		cache: null,
		...options
	});
	return { panel, ctrs };
}

describe('readRecordsPanel', () => {
	it('gives every record newest first, as the panel shows it', async () => {
		const { panel } = await read({
			[STUDENT]: [
				{
					id: 71,
					session_date: '2026-10-02 23:30:00',
					position: 'XXX_GND',
					instructor_id: Number(TAUGHT_BY),
					duration: '01:25:00',
					location: 2,
					score: 4,
					ots_status: 3,
					notes: '<p>Good.</p>'
				},
				{
					id: 72,
					session_date: '2026-10-09 01:00:00',
					position: 'YYY_DEL',
					facility_id: 'ZXX',
					instructor_id: 1000999,
					duration: null,
					location: null,
					score: null
				}
			]
		});

		expect(panel).toEqual({
			readable: true,
			records: [
				{
					id: 72,
					student: { cid: STUDENT, name: 'Ola Fern' },
					day: '2026-10-09',
					at: '2026-10-09T01:00:00Z',
					position: 'YYY_DEL',
					exam: null,
					instructor: 'CID 1000999',
					minutes: null,
					location: null,
					score: null,
					facility: 'ZXX',
					notes: '',
					lesson: null
				},
				{
					id: 71,
					student: { cid: STUDENT, name: 'Ola Fern' },
					day: '2026-10-02',
					at: '2026-10-02T23:30:00Z',
					position: 'XXX_GND',
					exam: 'recommended',
					instructor: 'Kit Marsh',
					minutes: 85,
					location: 'Sweatbox',
					score: 4,
					facility: 'ZID',
					notes: '<p>Good.</p>',
					lesson: null
				}
			]
		});
	});

	it("leaves out another facility's records unless asked for them", async () => {
		const { panel } = await read(
			{ [STUDENT]: [{ id: 71 }, { id: 72, facility_id: 'ZXX' }] },
			{ otherFacilities: false }
		);
		expect(panel.readable && panel.records.map((r) => r.id)).toEqual([71]);
	});

	it('cleans the notes of a script tag', async () => {
		const { panel } = await read({
			[STUDENT]: [{ id: 71, notes: '<p>Fine.</p><script>alert(1)</script>' }]
		});
		expect(panel.readable && panel.records[0].notes).toBe('<p>Fine.</p>');
	});

	it("shows a gradesheet's record as its lesson, once", async () => {
		const lesson = {
			id: 'gs-1',
			plan: 'S-GC-3',
			title: 'Taxi',
			result: { label: 'Passed', variant: 'green' as const }
		};
		const { panel } = await read(
			{ [STUDENT]: [{ id: 71 }, { id: 72 }] },
			{ lessons: new Map([[72, lesson]]) }
		);
		expect(panel.readable && panel.records.map((r) => [r.id, r.lesson])).toEqual([
			[72, lesson],
			[71, null]
		]);
	});

	it("says it can't read VATUSA when VATUSA refuses", async () => {
		const db = testDb();
		const ctrs = fakeVatusaRecords();
		ctrs.answer('list', 500);
		vi.stubGlobal('fetch', ctrs.fetch);
		vi.spyOn(console, 'error').mockImplementation(() => {});

		expect(
			await readRecordsPanel(db, ENV, STUDENT, { otherFacilities: true, now: NOW, cache: null })
		).toEqual({ readable: false });
	});

	it("says it can't read VATUSA with no key, and asks nothing", async () => {
		const db = testDb();
		const ctrs = fakeVatusaRecords();
		vi.stubGlobal('fetch', ctrs.fetch);
		vi.spyOn(console, 'error').mockImplementation(() => {});

		expect(
			await readRecordsPanel(db, {}, STUDENT, { otherFacilities: true, now: NOW, cache: null })
		).toEqual({ readable: false });
		expect(ctrs.calls).toEqual([]);
	});
});

describe('readTeacherRecordsPanel', () => {
	const OTHER_TEACHER = 1000311;
	const OFF_ROSTER = '1000399';
	const minutes = (n: number) => new Date(NOW.getTime() + n * 60_000);

	async function readTeacher(
		seeded: Parameters<typeof fakeVatusaRecords>[0],
		options: { now?: Date; cache?: Cache | null } = {}
	) {
		const db = testDb();
		await db
			.insert(rosterMembersTable)
			.values([
				rosterMember({ cid: STUDENT, firstName: 'Ola', lastName: 'Fern' }),
				rosterMember({ cid: TAUGHT_BY, firstName: 'Kit', lastName: 'Marsh' })
			]);
		const ctrs = fakeVatusaRecords(seeded);
		vi.stubGlobal('fetch', ctrs.fetch);
		vi.spyOn(console, 'error').mockImplementation(() => {});
		vi.spyOn(console, 'info').mockImplementation(() => {});
		const panel = () =>
			readTeacherRecordsPanel(db, ENV, TAUGHT_BY, { now: NOW, cache: null, ...options });
		return { panel, ctrs };
	}

	const seeded = {
		[STUDENT]: [
			{ id: 1, instructor_id: Number(TAUGHT_BY), session_date: '2026-10-01 18:00:00' },
			{ id: 2, instructor_id: Number(TAUGHT_BY), session_date: '2026-10-09 18:00:00' },
			{ id: 3, instructor_id: OTHER_TEACHER, session_date: '2026-10-20 18:00:00' }
		],
		[OFF_ROSTER]: [{ id: 4, instructor_id: Number(TAUGHT_BY), session_date: '2026-10-05 18:00:00' }]
	};

	it("keeps only the teacher's records, newest first, naming each student", async () => {
		const { panel } = await readTeacher(seeded);

		const result = await panel();
		expect(result.readable && result.records.map((r) => [r.id, r.student, r.instructor])).toEqual([
			[2, { cid: STUDENT, name: 'Ola Fern' }, 'Kit Marsh'],
			[4, { cid: OFF_ROSTER, name: `CID ${OFF_ROSTER}` }, 'Kit Marsh'],
			[1, { cid: STUDENT, name: 'Ola Fern' }, 'Kit Marsh']
		]);
	});

	it('is empty for a teacher who has filed none', async () => {
		const { panel } = await readTeacher({ [STUDENT]: [{ id: 3, instructor_id: OTHER_TEACHER }] });
		expect(await panel()).toEqual({ readable: true, records: [] });
	});

	it("says it can't read VATUSA when it refuses, and with no key", async () => {
		const { panel, ctrs } = await readTeacher(seeded);
		ctrs.answer('facility', 500);
		expect(await panel()).toEqual({ readable: false });

		const db = testDb();
		const keyless = fakeVatusaRecords(seeded);
		vi.stubGlobal('fetch', keyless.fetch);
		expect(await readTeacherRecordsPanel(db, {}, TAUGHT_BY, { now: NOW, cache: null })).toEqual({
			readable: false
		});
		expect(keyless.calls).toEqual([]);
	});

	it('makes one request for two loads within 15 minutes, and another after', async () => {
		const { cache } = fakeCache();
		const { ctrs, panel } = await readTeacher(seeded, { cache, now: NOW });
		await panel();
		await panel();
		expect(ctrs.sent('facility')).toHaveLength(1);

		const later = await readTeacher(seeded, { cache, now: minutes(16) });
		await later.panel();
		expect(later.ctrs.sent('facility')).toHaveLength(1);
	});

	it('makes one request for two loads at once', async () => {
		const { ctrs, panel } = await readTeacher(seeded);
		const [first, second] = await Promise.all([panel(), panel()]);
		expect(ctrs.sent('facility')).toHaveLength(1);
		expect(first).toEqual(second);
	});

	it('shows the cached copy when VATUSA refuses after it', async () => {
		const { cache } = fakeCache();
		const first = await readTeacher(seeded, { cache, now: NOW });
		const fresh = await first.panel();

		const later = await readTeacher(seeded, { cache, now: minutes(20) });
		later.ctrs.answer('facility', 503);
		expect(await later.panel()).toEqual(fresh);
		expect(later.ctrs.sent('facility')).toHaveLength(1);
	});

	it('logs each request to VATUSA by its path', async () => {
		const { panel } = await readTeacher(seeded);
		await panel();
		expect(console.info).toHaveBeenCalledWith(
			expect.stringContaining('VATUSA: GET /v2/facility/ZID/')
		);
	});
});

describe('narrowToRequest', () => {
	const row = (id: number, day: string, position: string, facility = 'ZID') =>
		({ id, day, position, facility }) as TrainingRecordRow;
	const records = [
		row(1, '2026-11-10', 'XXX_TWR'),
		row(2, '2026-11-01', 'XXX_GND'),
		row(3, '2026-10-20', 'XXX_DEL'),
		row(4, '2026-10-10', 'XXX_GND'),
		row(5, '2026-10-20', 'XXX_GND', 'ZXX'),
		row(6, '2026-10-25', 'XXX_APP'),
		row(7, '2026-10-26', 'XXX_DEP')
	];
	const request = {
		course: 'S-GC' as const,
		status: 'in-training' as const,
		// The evening of 14 Oct in Indianapolis is the 15th in Zulu: the day is the facility's.
		createdAt: new Date('2026-10-15T02:00:00Z'),
		statusSince: new Date('2026-10-16T12:00:00Z')
	};

	it("keeps Indy Center's records on the course's position types, from the request's day on", () => {
		expect(narrowToRequest(records, request, NOW)).toEqual({
			records: [records[1], records[2]],
			lead: { types: ['DEL', 'GND'], from: '2026-10-14', to: null }
		});
	});

	it('takes each course to its own position types', () => {
		const types = (course: string) =>
			narrowToRequest(records, { ...request, course } as typeof request, NOW).records.map(
				(r) => r.id
			);
		expect(types('A-GC')).toEqual([2]);
		expect(types('A-LC')).toEqual([1]);
		expect(types('T-RC')).toEqual([6, 7]);
		expect(types('E-RC')).toEqual([]);
	});

	it('stops at the day a closed request closed', () => {
		const closed = {
			...request,
			status: 'completed' as const,
			statusSince: new Date('2026-10-30T15:00:00Z')
		};
		expect(narrowToRequest(records, closed, NOW)).toEqual({
			records: [records[2]],
			lead: { types: ['DEL', 'GND'], from: '2026-10-14', to: '2026-10-30' }
		});
	});

	it('has none on the waitlist', () => {
		expect(narrowToRequest(records, { ...request, status: 'waitlist' }, NOW)).toEqual({
			records: [],
			lead: null
		});
	});
});
