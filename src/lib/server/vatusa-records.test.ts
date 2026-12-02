import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TrainingRecord } from '$lib/ctrs';
import { routeFetch } from '$lib/testing/fetch';
import { fakeVatusaRecords } from '$lib/testing/vatusa';
import { VatusaError } from './vatusa';
import {
	deleteTrainingRecord,
	fileTrainingRecord,
	findRecordByLink,
	listFacilityRecords,
	listTrainingRecords,
	updateTrainingRecord,
	VatusaUnreachable
} from './vatusa-records';

const KEY = 'made-up-key';
const LIVE = { VATUSA_API_KEY: KEY, CTRS_SUBMIT: 'live' };
const TEST = { VATUSA_API_KEY: KEY, CTRS_SUBMIT: 'test' };
const STUDENT = '1000301';
const INSTRUCTOR = '1000302';
const LINK = 'https://training.example.test/gradesheets/gs-7';

const SESSION: TrainingRecord = {
	sessionDate: '2026-11-20 18:30',
	position: 'XXX_GND',
	duration: '01:15',
	location: 2,
	otsStatus: 0,
	score: 3,
	notes: '<p>Taxi routes.</p>'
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

describe('listTrainingRecords', () => {
	it('reads each record with its duration, notes, score and location', async () => {
		vatusa({
			[STUDENT]: [
				{
					id: 611,
					instructor_id: 1000302,
					session_date: '2026-11-02 17:00:00',
					position: 'XXX_APP',
					duration: '01:45:00',
					notes: '<p>Sequencing.</p>',
					score: 4,
					location: 2,
					ots_status: 3
				}
			]
		});

		expect(await listTrainingRecords(LIVE, STUDENT)).toEqual([
			{
				id: 611,
				studentId: 1000301,
				instructorId: 1000302,
				sessionDate: '2026-11-02 17:00:00',
				facility: 'ZID',
				position: 'XXX_APP',
				otsStatus: 3,
				duration: '01:45:00',
				notes: '<p>Sequencing.</p>',
				score: 4,
				location: 2
			}
		]);
	});

	it('reads a record missing its duration, notes, score and location as nulls', async () => {
		vatusa({
			[STUDENT]: [{ id: 612, duration: null, notes: null, score: null, location: null }]
		});

		const [record] = await listTrainingRecords(TEST, STUDENT);

		expect(record).toMatchObject({ duration: null, notes: null, score: null, location: null });
	});

	it('throws on a record missing what is required', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn().mockResolvedValue(Response.json({ data: [{ id: 613, facility_id: 'ZID' }] }))
		);

		await expect(listTrainingRecords(LIVE, STUDENT)).rejects.toThrow(
			'VATUSA training records: unreadable body (VATUSA training records: a record is missing its id, date, facility or position)'
		);
	});

	it('throws VatusaError on a body that is not JSON', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('<html>oops</html>')));

		await expect(listTrainingRecords(LIVE, STUDENT)).rejects.toThrow(
			'VATUSA training records: unreadable body (not JSON)'
		);
	});

	it('throws VatusaError with VATUSA’s message on a refusal', async () => {
		vatusa().answer('list', { refuse: 'Forbidden' });

		await expect(listTrainingRecords(LIVE, STUDENT)).rejects.toMatchObject({
			status: 403,
			message: 'VATUSA training records: Forbidden'
		});
	});

	it('throws, calling nothing, with no key', async () => {
		const fake = vatusa();

		await expect(listTrainingRecords({}, STUDENT)).rejects.toThrow(
			'VATUSA training records: VATUSA_API_KEY is not set'
		);
		expect(fake.calls).toEqual([]);
	});

	it('throws VatusaUnreachable when the network fails', async () => {
		vatusa().answer('list', 'down');

		const listing = listTrainingRecords(LIVE, STUDENT);

		await expect(listing).rejects.toBeInstanceOf(VatusaUnreachable);
		await expect(listing).rejects.toBeInstanceOf(VatusaError);
	});

	it('gives up after ten seconds as a network failure', async () => {
		vi.useFakeTimers();
		vatusa().answer('list', 'hang');

		const listing = listTrainingRecords(LIVE, STUDENT);
		const settled = expect(listing).rejects.toBeInstanceOf(VatusaUnreachable);
		await vi.advanceTimersByTimeAsync(10_000);

		await settled;
	});

	it('is still waiting just short of ten seconds', async () => {
		vi.useFakeTimers();
		vatusa().answer('list', 'hang');

		let done = false;
		listTrainingRecords(LIVE, STUDENT).catch(() => (done = true));
		await vi.advanceTimersByTimeAsync(9_999);
		expect(done).toBe(false);
		await vi.advanceTimersByTimeAsync(1);
		expect(done).toBe(true);
	});
});

describe('listFacilityRecords', () => {
	it("reads the facility's records, every student's, with the key", async () => {
		const fake = vatusa({
			[STUDENT]: [{ id: 1, instructor_id: 1000302, score: 3 }],
			'1000303': [{ id: 2, instructor_id: null }]
		});

		const records = await listFacilityRecords(LIVE);

		expect(records.map((r) => [r.id, r.studentId, r.instructorId, r.score])).toEqual([
			[1, 1000301, 1000302, 3],
			[2, 1000303, null, null]
		]);
		expect(fake.sent('facility').map((call) => call.apikey)).toEqual([KEY]);
	});

	it('throws VatusaError with VATUSA’s message on a refusal', async () => {
		vatusa().answer('facility', { refuse: 'Forbidden' });

		await expect(listFacilityRecords(LIVE)).rejects.toMatchObject({
			status: 403,
			message: 'VATUSA training records: Forbidden'
		});
	});

	it('throws, calling nothing, with no key', async () => {
		const fake = vatusa();

		await expect(listFacilityRecords({})).rejects.toThrow(
			'VATUSA training records: VATUSA_API_KEY is not set'
		);
		expect(fake.calls).toEqual([]);
	});
});

describe('fileTrainingRecord', () => {
	it('is filed on an OK with an id, sending the session in the instructor’s name', async () => {
		const fake = vatusa({}, { nextId: 7001 });

		const filed = await fileTrainingRecord(LIVE, STUDENT, INSTRUCTOR, SESSION);

		expect(filed).toEqual({ outcome: 'filed', id: 7001 });
		expect(fake.sent('file')).toEqual([
			expect.objectContaining({
				cid: STUDENT,
				apikey: KEY,
				test: false,
				form: {
					instructor_id: INSTRUCTOR,
					session_date: '2026-11-20 18:30',
					position: 'XXX_GND',
					duration: '01:15',
					location: '2',
					ots_status: '0',
					notes: '<p>Taxi routes.</p>',
					score: '3'
				}
			})
		]);
	});

	it('is refused, with no message, on an OK without an id', async () => {
		vatusa().answer('file', 'no-id');

		expect(await fileTrainingRecord(LIVE, STUDENT, INSTRUCTOR, SESSION)).toEqual({
			outcome: 'refused',
			status: 200,
			message: null
		});
	});

	it('is refused, with VATUSA’s message, on an error in a 200', async () => {
		vatusa().answer('file', { error: 'Invalid duration' });

		expect(await fileTrainingRecord(LIVE, STUDENT, INSTRUCTOR, SESSION)).toEqual({
			outcome: 'refused',
			status: 200,
			message: 'Invalid duration'
		});
	});

	it('is refused, with VATUSA’s message, on a refusal', async () => {
		vatusa().answer('file', { refuse: 'Instructor not found', status: 400 });

		expect(await fileTrainingRecord(LIVE, STUDENT, INSTRUCTOR, SESSION)).toEqual({
			outcome: 'refused',
			status: 400,
			message: 'Instructor not found'
		});
	});

	it('is unreachable when VATUSA takes over ten seconds', async () => {
		vi.useFakeTimers();
		vatusa().answer('file', 'hang');

		const filing = fileTrainingRecord(LIVE, STUDENT, INSTRUCTOR, SESSION);
		await vi.advanceTimersByTimeAsync(10_000);

		expect(await filing).toEqual({ outcome: 'unreachable' });
	});

	it('is unreachable when the network fails', async () => {
		vatusa().answer('file', 'down');

		expect(await fileTrainingRecord(LIVE, STUDENT, INSTRUCTOR, SESSION)).toEqual({
			outcome: 'unreachable'
		});
	});

	it('sends nothing with no key', async () => {
		const fake = vatusa();

		expect(await fileTrainingRecord({ CTRS_SUBMIT: 'live' }, STUDENT, INSTRUCTOR, SESSION)).toEqual(
			{ outcome: 'no-key' }
		);
		expect(fake.calls).toEqual([]);
	});

	it('in test mode sends test=1, and an OK with no id is a test', async () => {
		const fake = vatusa();

		expect(await fileTrainingRecord(TEST, STUDENT, INSTRUCTOR, SESSION)).toEqual({
			outcome: 'test'
		});
		expect(fake.sent('file')).toEqual([expect.objectContaining({ test: true, saved: false })]);
		expect(fake.records(STUDENT)).toEqual([]);
	});

	it('treats any CTRS_SUBMIT but live as test mode', async () => {
		const fake = vatusa();

		expect(await fileTrainingRecord({ VATUSA_API_KEY: KEY }, STUDENT, INSTRUCTOR, SESSION)).toEqual(
			{ outcome: 'test' }
		);
		expect(fake.sent('file')[0].test).toBe(true);
	});

	it('in test mode is still refused on an error in a 200', async () => {
		vatusa().answer('file', { error: 'Invalid position' });

		expect(await fileTrainingRecord(TEST, STUDENT, INSTRUCTOR, SESSION)).toEqual({
			outcome: 'refused',
			status: 200,
			message: 'Invalid position'
		});
	});
});

describe('findRecordByLink', () => {
	const records = {
		[STUDENT]: [
			{ id: 621, notes: '<p>Another session.</p>' },
			{ id: 622, facility_id: 'ZAU', notes: `<p>Elsewhere.</p><p>${LINK}</p>` },
			{ id: 623, notes: `<p>Ours.</p><p><a href="${LINK}">${LINK}</a></p>` }
		]
	};

	it('finds this facility’s record whose notes hold the link', async () => {
		vatusa(records);

		expect(await findRecordByLink(LIVE, STUDENT, LINK)).toMatchObject({ id: 623 });
	});

	it('finds none when no record of ours holds it', async () => {
		vatusa(records);

		expect(await findRecordByLink(LIVE, STUDENT, `${LINK}0`)).toBeNull();
	});

	it('does not take a longer link that starts with it', async () => {
		vatusa({
			[STUDENT]: [
				{ id: 624, notes: `<p>Another.</p><p>${LINK}0</p>` },
				{ id: 625, notes: `<p>Another.</p><p><a href="${LINK}/edit">${LINK}/edit</a></p>` }
			]
		});

		expect(await findRecordByLink(LIVE, STUDENT, LINK)).toBeNull();
	});

	it('throws when the list fails, never answering none', async () => {
		vatusa(records).answer('list', 500);

		await expect(findRecordByLink(LIVE, STUDENT, LINK)).rejects.toMatchObject({
			status: 500,
			message: 'VATUSA training records: Internal error'
		});
	});
});

describe('updateTrainingRecord', () => {
	const seeded = {
		id: 631,
		session_date: '2026-11-03 18:00:00',
		position: 'XXX_TWR',
		notes: '<p>Pattern work.</p>',
		score: 4,
		location: 1
	};

	async function listed() {
		const [record] = await listTrainingRecords(LIVE, STUDENT);
		return record;
	}

	it('sends the changes with the record’s date and notes', async () => {
		const fake = vatusa({ [STUDENT]: [seeded] });

		const updated = await updateTrainingRecord(LIVE, await listed(), {
			duration: '02:00',
			score: 5
		});

		expect(updated).toEqual({ outcome: 'updated', unsupported: [] });
		expect(fake.sent('update')).toEqual([
			expect.objectContaining({
				id: 631,
				apikey: KEY,
				test: false,
				form: {
					session_date: '2026-11-03 18:00',
					notes: '<p>Pattern work.</p>',
					duration: '02:00',
					score: '5'
				}
			})
		]);
		expect(fake.records(STUDENT)[0]).toMatchObject({ duration: '02:00:00', score: 5 });
	});

	it('sends new notes with no newlines', async () => {
		const fake = vatusa({ [STUDENT]: [seeded] });

		await updateTrainingRecord(LIVE, await listed(), {
			sessionDate: '2026-11-04 19:30',
			notes: '<p>One.</p>\n<p>Two.</p>\r\n<p>Three.</p>'
		});

		expect(fake.sent('update')[0].form).toEqual({
			session_date: '2026-11-04 19:30',
			notes: '<p>One.</p> <p>Two.</p> <p>Three.</p>'
		});
	});

	it('names what VATUSA can’t take and sends the rest', async () => {
		const fake = vatusa({ [STUDENT]: [seeded] });

		const updated = await updateTrainingRecord(LIVE, await listed(), {
			location: 0,
			score: null,
			notes: '',
			position: 'XXX_GND'
		});

		expect(updated).toEqual({ outcome: 'updated', unsupported: ['location', 'score', 'notes'] });
		expect(fake.sent('update')[0].form).toEqual({
			session_date: '2026-11-03 18:00',
			notes: '<p>Pattern work.</p>',
			position: 'XXX_GND'
		});
	});

	it('is refused with VATUSA’s message', async () => {
		const fake = vatusa({ [STUDENT]: [seeded] });
		fake.answer('update', { refuse: 'Cannot modify an exam record' }, 631);

		expect(await updateTrainingRecord(LIVE, await listed(), { score: 2 })).toEqual({
			outcome: 'refused',
			status: 403,
			message: 'Cannot modify an exam record'
		});
	});

	it('is unreachable when the network fails', async () => {
		const fake = vatusa({ [STUDENT]: [seeded] });
		fake.answer('update', 'down');

		expect(await updateTrainingRecord(LIVE, await listed(), { score: 2 })).toEqual({
			outcome: 'unreachable'
		});
	});

	it('in test mode sends nothing, saying it was a test and what VATUSA couldn’t take', async () => {
		const fake = vatusa({ [STUDENT]: [seeded] });
		const record = await listed();

		expect(await updateTrainingRecord(TEST, record, { score: null, duration: '02:00' })).toEqual({
			outcome: 'test',
			unsupported: ['score']
		});
		expect(fake.sent('update')).toEqual([]);
		expect(fake.records(STUDENT)[0]).toMatchObject({ score: 4, duration: '01:00:00' });
	});
});

describe('deleteTrainingRecord', () => {
	it('deletes the record', async () => {
		const fake = vatusa({ [STUDENT]: [{ id: 641 }, { id: 642 }] });

		expect(await deleteTrainingRecord(LIVE, 641)).toEqual({ outcome: 'deleted' });
		expect(fake.sent('delete')).toEqual([
			expect.objectContaining({ id: 641, apikey: KEY, test: false })
		]);
		expect(fake.records(STUDENT).map((r) => r.id)).toEqual([642]);
	});

	it('is refused with VATUSA’s message', async () => {
		const fake = vatusa({ [STUDENT]: [{ id: 641 }] });
		fake.answer('delete', { refuse: 'Cannot delete an exam record' }, 641);

		expect(await deleteTrainingRecord(LIVE, 641)).toEqual({
			outcome: 'refused',
			status: 403,
			message: 'Cannot delete an exam record'
		});
	});

	it('is unreachable when VATUSA takes over ten seconds', async () => {
		vi.useFakeTimers();
		vatusa({ [STUDENT]: [{ id: 641 }] }).answer('delete', 'hang');

		const deleting = deleteTrainingRecord(LIVE, 641);
		await vi.advanceTimersByTimeAsync(10_000);

		expect(await deleting).toEqual({ outcome: 'unreachable' });
	});

	it('in test mode sends nothing, since VATUSA’s delete ignores test=1', async () => {
		const fake = vatusa({ [STUDENT]: [{ id: 641 }] });

		expect(await deleteTrainingRecord(TEST, 641)).toEqual({ outcome: 'test' });
		expect(fake.calls).toEqual([]);
		expect(fake.records(STUDENT)).toHaveLength(1);
	});
});
