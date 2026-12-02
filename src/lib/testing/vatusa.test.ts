import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TrainingRecord } from '$lib/ctrs';
import { fetchCtrsRecords, submitTrainingRecord, VatusaError } from '$lib/server/vatusa';
import { routeFetch } from './fetch';
import { fakeVatusaRecords, VATUSA_URL } from './vatusa';

const KEY = 'made-up-key';
const ENV = { VATUSA_API_KEY: KEY };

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

/** A raw call, for the verbs the app has no function for yet. */
const call = (path: string, init: RequestInit) => fetch(`${VATUSA_URL}${path}?apikey=${KEY}`, init);
const form = (fields: Record<string, string>) => ({
	headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
	body: new URLSearchParams(fields)
});

afterEach(() => {
	vi.unstubAllGlobals();
});

describe('fakeVatusaRecords', () => {
	it('lists a student’s records, filling what a seed leaves out', async () => {
		vatusa({ '1000001': [{ id: 501, instructor_id: 1000900, ots_status: 1 }] });

		const [found] = await fetchCtrsRecords(ENV, '1000001');

		expect(found).toEqual({
			id: 501,
			studentId: 1000001,
			instructorId: 1000900,
			sessionDate: '2026-10-01 19:00:00',
			facility: 'ZID',
			position: 'XXX_TWR',
			otsStatus: 1
		});
		expect(await fetchCtrsRecords(ENV, '1000002')).toEqual([]);
	});

	it('files a record, which the list then holds, and records what was sent', async () => {
		const fake = vatusa();

		const filed = await submitTrainingRecord(KEY, '1000001', '1000900', SESSION, { test: false });

		expect(filed).toEqual({ id: 90000 });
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

		const filed = await submitTrainingRecord(KEY, '1000001', '1000900', SESSION, { test: true });

		expect(filed).toEqual({ id: null });
		expect(fake.records('1000001')).toEqual([]);
		expect(fake.sent('file')).toEqual([expect.objectContaining({ test: true, saved: false })]);
	});

	it('answers a filing 200 with data.status "error" when told to', async () => {
		const fake = vatusa();
		fake.answer('file', { error: 'Invalid duration' });

		const response = await call('/v2/user/1000001/training/record', {
			method: 'POST',
			...form({ duration: '99:99' })
		});

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ data: { status: 'error', msg: 'Invalid duration' } });
		expect(fake.records('1000001')).toEqual([]);
	});

	it('answers a filing OK with no id when told to', async () => {
		vatusa().answer('file', 'no-id');

		const filed = await submitTrainingRecord(KEY, '1000001', '1000900', SESSION, { test: false });

		expect(filed).toEqual({ id: null });
	});

	it('refuses with a message, 403 unless told otherwise', async () => {
		const fake = vatusa();
		fake.answer('file', { refuse: 'Student already has a passing exam' });

		const filing = submitTrainingRecord(KEY, '1000001', '1000900', SESSION, { test: false });

		await expect(filing).rejects.toBeInstanceOf(VatusaError);
		await expect(filing).rejects.toMatchObject({
			status: 403,
			message: 'Student already has a passing exam'
		});
	});

	it('fails one student’s list with a status, and another’s at the network', async () => {
		const fake = vatusa({ '1000003': [{ id: 7 }] });
		fake.answer('list', 500, '1000001');
		fake.answer('list', 'down', '1000002');

		await expect(fetchCtrsRecords(ENV, '1000001')).rejects.toMatchObject({
			status: 500,
			message: 'VATUSA training records: Internal error'
		});
		await expect(fetchCtrsRecords(ENV, '1000002')).rejects.toThrow('fetch failed');
		expect(await fetchCtrsRecords(ENV, '1000003')).toHaveLength(1);
	});

	it('hangs until the request is aborted', async () => {
		vatusa().answer('list', 'hang');
		const timeout = new AbortController();

		const listing = call('/v2/user/1000001/training/records', { signal: timeout.signal });
		timeout.abort(new DOMException('timed out', 'TimeoutError'));

		await expect(listing).rejects.toThrow('timed out');
	});

	it('updates a record from a form, test=1 or not', async () => {
		const fake = vatusa({ '1000001': [{ id: 501, notes: 'Old notes' }] });

		const response = await fetch(`${VATUSA_URL}/v2/training/record/501?apikey=${KEY}&test=1`, {
			method: 'PUT',
			...form({ session_date: '2026-10-25 19:00', notes: 'New notes' })
		});

		expect(await response.json()).toEqual({ data: { status: 'OK' }, testing: false });
		expect(fake.records('1000001')[0]).toMatchObject({
			notes: 'New notes',
			session_date: '2026-10-25 19:00:00'
		});
		expect(fake.sent('update')).toEqual([
			expect.objectContaining({ id: 501, test: true, saved: true })
		]);
	});

	it('deletes a record, ignoring test=1 as VATUSA does', async () => {
		const fake = vatusa({ '1000001': [{ id: 501 }, { id: 502 }] });

		const response = await fetch(`${VATUSA_URL}/v2/training/record/501?apikey=${KEY}&test=1`, {
			method: 'DELETE'
		});

		expect(response.status).toBe(200);
		expect(fake.records('1000001').map((r) => r.id)).toEqual([502]);
	});

	it('answers 404 for a record it does not hold, and odd answers by record id', async () => {
		const fake = vatusa({ '1000001': [{ id: 501 }] });
		fake.answer('delete', { refuse: 'Cannot delete an exam record' }, 501);

		const missing = await call('/v2/training/record/999', { method: 'DELETE' });
		const refused = await call('/v2/training/record/501', { method: 'DELETE' });

		expect(missing.status).toBe(404);
		expect(refused.status).toBe(403);
		expect(await refused.json()).toEqual({ data: { msg: 'Cannot delete an exam record' } });
		expect(fake.records('1000001')).toHaveLength(1);
	});
});
