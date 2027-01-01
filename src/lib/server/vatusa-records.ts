/**
 * VATUSA's training records (CTRS): the only code that calls them. List a
 * student's (fresh, or through the shared cache for a page), file one, find
 * one by a link in its notes, update and delete. It owns the API key, test
 * mode (`CTRS_SUBMIT`) and what counts as filed. Roster and academy calls stay
 * in `vatusa.ts`.
 */
import { FACILITY_ID } from '$lib/config';
import { ctrsMode, type OtsStatus, type TrainingRecord } from '$lib/ctrs';
import { parseCtrsRecords, type CtrsRecord } from './ctrs-records';
import { readThroughCache, type CacheOptions } from './vatusa-cache';
import { VatusaError } from './vatusa';

const VATUSA_API_BASE_URL = 'https://api.vatusa.net';

/** A call that takes longer than this is a network failure. */
const TIMEOUT_MS = 10_000;

/** The Worker's settings this module reads. */
export type RecordsEnv =
	(Partial<Pick<Env, 'VATUSA_API_KEY'>> & { CTRS_SUBMIT?: string }) | undefined;

/**
 * Whether a key is set, and whether filing is `live` or a `test`: `CTRS_SUBMIT`
 * anything but `live` is a test, in which VATUSA checks a filing and saves
 * nothing, and update and delete are not called at all.
 */
export function recordsSettings(env: RecordsEnv): { keySet: boolean; mode: 'live' | 'test' } {
	return { keySet: apiKeyOf(env) !== null, mode: ctrsMode(env?.CTRS_SUBMIT) };
}

/** VATUSA didn't answer: the network failed, or it took over ten seconds. */
export class VatusaUnreachable extends VatusaError {
	constructor() {
		super(0, 'VATUSA training records: no answer (network failure or timeout)');
	}
}

/** How a filing, update or delete that wasn't done went. */
export type NotDone =
	/** VATUSA answered other than OK; `message` is what it said, if anything. */
	| { outcome: 'refused'; status: number; message: string | null }
	/** No answer, or none in time: VATUSA may have done it. */
	| { outcome: 'unreachable' }
	| { outcome: 'no-key' };

/** Test mode: nothing was saved on VATUSA. */
export type Tested = { outcome: 'test' };

export type FileResult = { outcome: 'filed'; id: number } | Tested | NotDone;

/**
 * Changes to a record. VATUSA can't set the location to classroom (0), or
 * clear a score or the notes.
 */
export type RecordChanges = Partial<{
	/** `YYYY-MM-DD HH:MM`, Zulu. */
	sessionDate: string;
	position: string;
	/** `HH:MM`. */
	duration: string;
	location: 0 | 1 | 2;
	otsStatus: OtsStatus;
	score: number | null;
	notes: string | null;
}>;

/** A change VATUSA can't take. */
export type UnsupportedChange = 'location' | 'score' | 'notes';

export type UpdateResult =
	| { outcome: 'updated'; unsupported: UnsupportedChange[] }
	| (Tested & { unsupported: UnsupportedChange[] })
	| NotDone;

export type DeleteResult = { outcome: 'deleted' } | Tested | NotDone;

/**
 * Every training record a controller has, across facilities. Throws
 * VatusaError on a refusal, a body that can't be read or no key, and
 * VatusaUnreachable when VATUSA doesn't answer. Called in test mode too.
 */
export async function listTrainingRecords(
	env: RecordsEnv,
	cid: string | number
): Promise<CtrsRecord[]> {
	return listRecordsAt(env, `/v2/user/${encodeURIComponent(String(cid))}/training/records`);
}

const FACILITY_RECORDS_PATH = `/v2/facility/${FACILITY_ID}/training/records`;

/**
 * Every training record filed at Indy Center, by anyone, for any student: one
 * unpaged call that grows with every record there has ever been. Throws as
 * `listTrainingRecords` does. A page reads it through `readFacilityRecords`.
 */
export function listFacilityRecords(env: RecordsEnv): Promise<CtrsRecord[]> {
	return listRecordsAt(env, FACILITY_RECORDS_PATH);
}

async function listRecordsAt(env: RecordsEnv, path: string): Promise<CtrsRecord[]> {
	const apiKey = apiKeyOf(env);
	if (!apiKey) throw new VatusaError(0, 'VATUSA training records: VATUSA_API_KEY is not set');

	const answer = await send(
		`${VATUSA_API_BASE_URL}${path}?apikey=${encodeURIComponent(apiKey)}`,
		{}
	);
	if (answer === 'unreachable') throw new VatusaUnreachable();
	if (!answer.ok) {
		throw new VatusaError(
			answer.status,
			`VATUSA training records: ${messageOf(answer.body) ?? answer.text}`
		);
	}
	try {
		if (answer.body === undefined) throw new Error('not JSON');
		return parseCtrsRecords(answer.body);
	} catch (error) {
		throw new VatusaError(
			answer.status,
			`VATUSA training records: unreadable body (${error instanceof Error ? error.message : error})`
		);
	}
}

/**
 * Every training record a controller has, as `listTrainingRecords` gives
 * them, for showing on a page: through the shared cache, so viewers within 15
 * minutes of each other share one request, and a refusal gives the copy kept
 * where there is one (`readThroughCache`). Throws as `listTrainingRecords`
 * does when there is no copy.
 */
export function readTrainingRecords(
	env: RecordsEnv,
	cid: string | number,
	options: CacheOptions
): Promise<CtrsRecord[]> {
	return readThroughCache(
		`/v2/user/${encodeURIComponent(String(cid))}/training/records`,
		() => listTrainingRecords(env, cid),
		options
	);
}

/**
 * The facility's records, as `listFacilityRecords` gives them, for showing on
 * a page: through the same shared cache as `readTrainingRecords`, so every
 * viewer of every teacher's page shares one request per 15 minutes.
 */
export function readFacilityRecords(env: RecordsEnv, options: CacheOptions): Promise<CtrsRecord[]> {
	return readThroughCache(FACILITY_RECORDS_PATH, () => listFacilityRecords(env), options);
}

/**
 * The student's record of this facility whose notes hold `link`, or null when
 * there is none. A list that fails throws, as `listTrainingRecords` does: it
 * is never "none".
 *
 * The link must stand whole: a character that could carry a URL on (`gs-70`
 * for `gs-7`, `/edit`) on either side means another link. When several
 * records hold it, the first VATUSA lists is returned; which one should count
 * is not settled yet.
 */
export async function findRecordByLink(
	env: RecordsEnv,
	cid: string | number,
	link: string
): Promise<CtrsRecord | null> {
	const records = await listTrainingRecords(env, cid);
	return records.find((record) => recordHoldsLink(record, link)) ?? null;
}

/** Whether a record of this facility holds `link` whole in its notes, as `findRecordByLink` asks. */
export function recordHoldsLink(record: CtrsRecord, link: string): boolean {
	return record.facility === FACILITY_ID && holdsLink(record.notes ?? '', link);
}

/** Any character a URL may hold (RFC 3986, with `%`). */
const URL_CHARACTER = /[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]/;

function holdsLink(notes: string, link: string): boolean {
	if (!link) return false;
	for (let at = notes.indexOf(link); at >= 0; at = notes.indexOf(link, at + 1)) {
		const before = notes[at - 1] ?? '';
		const after = notes[at + link.length] ?? '';
		if (!URL_CHARACTER.test(before) && !URL_CHARACTER.test(after)) return true;
	}
	return false;
}

/**
 * File a session in VATUSA's training records, in `instructorCid`'s name. The
 * key must be the student's home facility's, or one they visit.
 *
 * `mode` is the Worker's setting unless given (a gradesheet keeps its own).
 * Filed means a 2xx, `data.status` "OK" and an id. In test mode it is sent
 * with `test=1`, and an OK, with or without an id, is `test`. Anything else is
 * refused, with VATUSA's message where it gave one.
 */
export async function fileTrainingRecord(
	env: RecordsEnv,
	studentCid: string,
	instructorCid: string,
	record: TrainingRecord,
	mode: 'live' | 'test' = recordsSettings(env).mode
): Promise<FileResult> {
	const apiKey = apiKeyOf(env);
	if (!apiKey) return { outcome: 'no-key' };

	const query = new URLSearchParams({ apikey: apiKey });
	if (mode === 'test') query.set('test', '1');

	const form = new URLSearchParams({
		instructor_id: instructorCid,
		session_date: record.sessionDate,
		position: record.position,
		duration: record.duration,
		location: String(record.location),
		ots_status: String(record.otsStatus),
		notes: record.notes
	});
	if (record.score !== null) form.set('score', String(record.score));

	const answer = await send(
		`${VATUSA_API_BASE_URL}/v2/user/${encodeURIComponent(studentCid)}/training/record?${query}`,
		formRequest('POST', form)
	);
	if (answer === 'unreachable') return { outcome: 'unreachable' };
	if (!isOk(answer)) return refusal(answer);
	if (mode === 'test') return { outcome: 'test' };
	const id = (answer.body as { data?: { id?: unknown } }).data?.id;
	if (typeof id !== 'number') return refusal(answer);
	return { outcome: 'filed', id };
}

/**
 * Change a record VATUSA holds. `record` is the record as listed: VATUSA wants
 * the date and the notes on every update, so they are sent from it when the
 * changes leave them out, and the notes go with no newlines. A change VATUSA
 * can't take (classroom, clearing a score or the notes) is not sent, and is
 * named in `unsupported`; the rest are. Not called at all in test mode, which
 * VATUSA's update ignores.
 */
export async function updateTrainingRecord(
	env: RecordsEnv,
	record: CtrsRecord,
	changes: RecordChanges
): Promise<UpdateResult> {
	const unsupported: UnsupportedChange[] = [];
	if (changes.location === 0 && record.location !== 0) unsupported.push('location');
	if ('score' in changes && changes.score === null && record.score !== null) {
		unsupported.push('score');
	}
	if ('notes' in changes && !changes.notes && record.notes) unsupported.push('notes');

	if (recordsSettings(env).mode === 'test') return { outcome: 'test', unsupported };
	const apiKey = apiKeyOf(env);
	if (!apiKey) return { outcome: 'no-key' };

	const notes = (changes.notes || record.notes || '').replace(/[\r\n]+/g, ' ');
	const form = new URLSearchParams({
		session_date: (changes.sessionDate ?? record.sessionDate).slice(0, 16),
		notes
	});
	if (changes.position !== undefined) form.set('position', changes.position);
	if (changes.duration !== undefined) form.set('duration', changes.duration);
	if (changes.location !== undefined && changes.location !== 0) {
		form.set('location', String(changes.location));
	}
	if (changes.otsStatus !== undefined) form.set('ots_status', String(changes.otsStatus));
	if (changes.score != null) form.set('score', String(changes.score));

	const answer = await send(recordAddress(record.id, apiKey), formRequest('PUT', form));
	if (answer === 'unreachable') return { outcome: 'unreachable' };
	if (!isOk(answer)) return refusal(answer);
	return { outcome: 'updated', unsupported };
}

/**
 * Delete a record VATUSA holds, for good. Not called at all in test mode:
 * VATUSA's delete ignores `test=1`.
 */
export async function deleteTrainingRecord(env: RecordsEnv, id: number): Promise<DeleteResult> {
	if (recordsSettings(env).mode === 'test') return { outcome: 'test' };
	const apiKey = apiKeyOf(env);
	if (!apiKey) return { outcome: 'no-key' };

	const answer = await send(recordAddress(id, apiKey), { method: 'DELETE' });
	if (answer === 'unreachable') return { outcome: 'unreachable' };
	if (!isOk(answer)) return refusal(answer);
	return { outcome: 'deleted' };
}

function apiKeyOf(env: RecordsEnv): string | null {
	return env?.VATUSA_API_KEY?.trim() || null;
}

function recordAddress(id: number, apiKey: string): string {
	return `${VATUSA_API_BASE_URL}/v2/training/record/${id}?apikey=${encodeURIComponent(apiKey)}`;
}

function formRequest(method: string, form: URLSearchParams): RequestInit {
	return {
		method,
		headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
		body: form
	};
}

type Answer = { ok: boolean; status: number; text: string; body: unknown };

/**
 * One call, answered in full within ten seconds, or `unreachable`: the
 * network failed, or VATUSA took too long to answer or to send the body.
 */
async function send(url: string, init: RequestInit): Promise<Answer | 'unreachable'> {
	const controller = new AbortController();
	const timer = setTimeout(
		() => controller.abort(new DOMException('VATUSA took too long', 'TimeoutError')),
		TIMEOUT_MS
	);
	try {
		const response = await fetch(url, { ...init, signal: controller.signal });
		const text = await response.text();
		let body: unknown;
		try {
			body = JSON.parse(text);
		} catch {
			body = undefined;
		}
		return { ok: response.ok, status: response.status, text, body };
	} catch (error) {
		console.error('VATUSA training records: no answer', error);
		return 'unreachable';
	} finally {
		clearTimeout(timer);
	}
}

/** A 2xx with `data.status` "OK". */
function isOk(answer: Answer): boolean {
	const status = (answer.body as { data?: { status?: unknown } } | undefined)?.data?.status;
	return answer.ok && status === 'OK';
}

function messageOf(body: unknown): string | null {
	const { data, msg } = (body ?? {}) as { data?: { msg?: unknown }; msg?: unknown };
	const message = typeof data?.msg === 'string' ? data.msg : typeof msg === 'string' ? msg : null;
	return message?.trim() || null;
}

/** VATUSA's message: `data.msg` or `msg`; for a refusal that isn't JSON, its text. */
function refusal(answer: Answer): NotDone {
	const message =
		messageOf(answer.body) ?? (answer.body === undefined ? answer.text.trim() || null : null);
	return { outcome: 'refused', status: answer.status, message };
}
