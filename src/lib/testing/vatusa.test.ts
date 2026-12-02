import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TrainingRecord } from '$lib/ctrs';
import {
	deleteTrainingRecord,
	fileTrainingRecord,
	listTrainingRecords,
	updateTrainingRecord
} from '$lib/server/vatusa-records';
import { routeFetch } from './fetch';
import { fakeVatusaRecords } from './vatusa';

const KEY = 'made-up-key';
const LIVE = { VATUSA_API_KEY: KEY, CTRS_SUBMIT: 'live' };
const TEST = { VATUSA_API_KEY: KEY, CTRS_SUBMIT: 'test' };

const SESSION: TrainingRecord = {
	sessionDate: '2026-10-25 19:00',
	position: 'XXX_TWR',
	duration: '01:30',
	location: 1,
	otsStatus: 0,
	score: 4,
	notes: '<p>Worked the pattern.</p>'
};

function vatusa(...args: Parameters<typeof fakeVatusaRecords>) {
	const fake = fakeVatusaRecords(...args);
	vi.stubGlobal('fetch', routeFetch(fake));
	return fake;
}

beforeEach(() => {
	vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

// Through `$lib/server/vatusa-records`, the only code that calls these addresses.
describe('fakeVatusaRecords', () => {
	it('lists a student’s records, filling what a seed leaves out', async () => {
		vatusa({ '1000001': [{ id: 501, instructor_id: 1000900, ots_status: 1 }] });

		const [found] = await listTrainingRecords(LIVE, '1000001');

		expect(found).toEqual({
			id: 501,
			studentId: 1000001,
			instructorId: 1000900,
			sessionDate: '2026-10-01 19:00:00',
			facility: 'ZID',
			position: 'XXX_TWR',
			otsStatus: 1,
			duration: '01:00:00',
			notes: null,
			score: null,
			location: 1
		});
		expect(await listTrainingRecords(LIVE, '1000002')).toEqual([]);
	});

	it('files a record, which the list then holds, and records what was sent', async () => {
		const fake = vatusa();

		const filed = await fileTrainingRecord(LIVE, '1000001', '1000900', SESSION);

		expect(filed).toEqual({ outcome: 'filed', id: 90000 });
		expect(fake.records('1000001')).toMatchObject([
			{
				id: 90000,
				instructor_id: 1000900,
				session_date: '2026-10-25 19:00:00',
				duration: '01:30:00',
				score: 4,
				notes: '<p>Worked the pattern.</p>'
			}
		]);
		expect(fake.sent('file')).toEqual([
			expect.objectContaining({
				cid: '1000001',
				apikey: KEY,
				test: false,
				saved: true,
				form: expect.objectContaining({ instructor_id: '1000900', position: 'XXX_TWR' })
			})
		]);
	});

	it('files with test=1 as VATUSA does: OK, a null id, nothing saved', async () => {
		const fake = vatusa();

		expect(await fileTrainingRecord(TEST, '1000001', '1000900', SESSION)).toEqual({
			outcome: 'test'
		});
		expect(fake.records('1000001')).toEqual([]);
		expect(fake.sent('file')).toEqual([expect.objectContaining({ test: true, saved: false })]);
	});

	it('answers a filing 200 with data.status "error" when told to', async () => {
		const fake = vatusa();
		fake.answer('file', { error: 'Invalid duration' });

		expect(await fileTrainingRecord(LIVE, '1000001', '1000900', SESSION)).toEqual({
			outcome: 'refused',
			status: 200,
			message: 'Invalid duration'
		});
		expect(fake.records('1000001')).toEqual([]);
	});

	it('answers a filing OK with no id when told to', async () => {
		const fake = vatusa();
		fake.answer('file', 'no-id');

		expect(await fileTrainingRecord(LIVE, '1000001', '1000900', SESSION)).toEqual({
			outcome: 'refused',
			status: 200,
			message: null
		});
		expect(fake.records('1000001')).toEqual([]);
	});

	it('refuses with a message, 403 unless told otherwise', async () => {
		vatusa().answer('file', { refuse: 'Student already has a passing exam' });

		expect(await fileTrainingRecord(LIVE, '1000001', '1000900', SESSION)).toEqual({
			outcome: 'refused',
			status: 403,
			message: 'Student already has a passing exam'
		});
	});

	it('fails one student’s list with a status, and another’s at the network', async () => {
		const fake = vatusa({ '1000003': [{ id: 7 }] });
		fake.answer('list', 500, '1000001');
		fake.answer('list', 'down', '1000002');

		await expect(listTrainingRecords(LIVE, '1000001')).rejects.toMatchObject({
			status: 500,
			message: 'VATUSA training records: Internal error'
		});
		await expect(listTrainingRecords(LIVE, '1000002')).rejects.toThrow(
			'VATUSA training records: no answer (network failure or timeout)'
		);
		expect(await listTrainingRecords(LIVE, '1000003')).toHaveLength(1);
	});

	it('hangs until the request is aborted', async () => {
		vi.useFakeTimers();
		vatusa().answer('list', 'hang');

		const listing = listTrainingRecords(LIVE, '1000001');
		const settled = expect(listing).rejects.toThrow('no answer');
		await vi.advanceTimersByTimeAsync(10_000);

		await settled;
	});

	it('updates a record from a form', async () => {
		const fake = vatusa({ '1000001': [{ id: 501, notes: 'Old notes' }] });
		const [record] = await listTrainingRecords(LIVE, '1000001');

		expect(
			await updateTrainingRecord(LIVE, record, {
				sessionDate: '2026-10-25 19:00',
				notes: 'New notes'
			})
		).toEqual({ outcome: 'updated', unsupported: [] });
		expect(fake.records('1000001')[0]).toMatchObject({
			notes: 'New notes',
			session_date: '2026-10-25 19:00:00'
		});
		expect(fake.sent('update')).toEqual([expect.objectContaining({ id: 501, saved: true })]);
	});

	it('deletes a record', async () => {
		const fake = vatusa({ '1000001': [{ id: 501 }, { id: 502 }] });

		expect(await deleteTrainingRecord(LIVE, 501)).toEqual({ outcome: 'deleted' });
		expect(fake.records('1000001').map((r) => r.id)).toEqual([502]);
	});

	it('answers 404 for a record it does not hold, and odd answers by record id', async () => {
		const fake = vatusa({ '1000001': [{ id: 501 }] });
		fake.answer('delete', { refuse: 'Cannot delete an exam record' }, 501);

		expect(await deleteTrainingRecord(LIVE, 999)).toEqual({
			outcome: 'refused',
			status: 404,
			message: 'Record not found'
		});
		expect(await deleteTrainingRecord(LIVE, 501)).toEqual({
			outcome: 'refused',
			status: 403,
			message: 'Cannot delete an exam record'
		});
		expect(fake.records('1000001')).toHaveLength(1);
	});
});
