/**
 * VATUSA's training records (CTRS), faked over `fetch`. Test-only: nothing in
 * the app imports it. Records and people are made up; the answers follow
 * VATUSA's API as the app meets it.
 */
import { failWith, type Failure, type FakeService } from './fetch';

export const VATUSA_URL = 'https://api.vatusa.net';

/** One record as VATUSA's list returns it. */
export type VatusaRecord = {
	id: number;
	student_id: number;
	instructor_id: number | null;
	session_date: string;
	facility_id: string;
	position: string;
	duration: string | null;
	movements: number | null;
	score: number | null;
	notes: string | null;
	location: number | null;
	ots_status: number;
	ots_eval_id: number | null;
	is_cbt: boolean;
	solo_granted: boolean;
	modified_by: number | null;
	created_at: string;
	updated_at: string;
};

/** A record as a test seeds it: anything left out takes a made-up default. */
export type SeededRecord = Partial<VatusaRecord> & Pick<VatusaRecord, 'id'>;

/** `facility` is the facility's whole list (every student's records at ZID). */
export type RecordVerb = 'list' | 'facility' | 'file' | 'update' | 'delete';

/**
 * How a call answers instead of doing its work:
 * - `{ error }`: 200, with `data.status: "error"` and `error` as `data.msg`;
 * - `'no-id'`: 200, `data.status: "OK"` and a null id, saving nothing;
 * - `{ refuse, status }`: `status` (403 when left out) with `refuse` as `data.msg`;
 * - a `Failure`: a bare status, `'down'` or `'hang'`.
 */
export type RecordsAnswer =
	{ error: string } | 'no-id' | { refuse: string; status?: number } | Failure;

/** One request the fake was sent. `form` is the body's fields (none for a list or delete). */
export type RecordsCall = {
	verb: RecordVerb | 'other';
	method: string;
	/** The student's CID, for a list or a filing. */
	cid: string | null;
	/** The record's id, for an update or a delete. */
	id: number | null;
	apikey: string | null;
	test: boolean;
	form: Record<string, string>;
	/** False when it answered other than OK, or saved nothing (`test=1`). */
	saved: boolean;
};

const ok = (data: Record<string, unknown>, testing = false) =>
	Response.json({ data: { status: 'OK', ...data }, testing });

/**
 * VATUSA's training records for `records` (by student CID), as the app calls
 * them: list (a GET by student), file (a POST by student, a form), update (a
 * PUT by record id, a form) and delete (a DELETE by record id), at the
 * addresses `$lib/server/vatusa-records.ts` calls.
 *
 * Filing with `test=1` answers OK with a null id and saves nothing, as VATUSA
 * does. Update and delete **ignore `test=1`** and change the record anyway:
 * VATUSA's delete does, and a test then sees that the app called them at all.
 * A record id it doesn't hold is a 404. New records take ids from `nextId`.
 *
 * `answer(verb, answer, cid?)` makes that verb (for one student, or one record
 * id, when given) answer otherwise from then on. `calls` holds every request;
 * `records(cid)` what is saved now.
 */
export function fakeVatusaRecords(
	records: Record<string, SeededRecord[]> = {},
	options: { nextId?: number; facility?: string } = {}
) {
	const facility = options.facility ?? 'ZID';
	let nextId = options.nextId ?? 90_000;
	const saved = new Map<string, VatusaRecord[]>();
	const record = (cid: string, seeded: SeededRecord): VatusaRecord => ({
		student_id: Number(cid),
		instructor_id: null,
		session_date: '2026-10-01 19:00:00',
		facility_id: facility,
		position: 'XXX_TWR',
		duration: '01:00:00',
		movements: null,
		score: null,
		notes: null,
		location: 1,
		ots_status: 0,
		ots_eval_id: null,
		is_cbt: false,
		solo_granted: false,
		modified_by: null,
		created_at: '2026-10-01T20:00:00.000000Z',
		updated_at: '2026-10-01T20:00:00.000000Z',
		...seeded
	});
	for (const [cid, list] of Object.entries(records)) {
		saved.set(
			cid,
			list.map((seeded) => record(cid, seeded))
		);
	}

	const calls: RecordsCall[] = [];
	const answers: { verb: RecordVerb; answer: RecordsAnswer; target?: string }[] = [];

	const find = (id: number) => {
		for (const [cid, list] of saved) {
			const index = list.findIndex((r) => r.id === id);
			if (index >= 0) return { cid, list, index };
		}
		return null;
	};

	/** The form's fields, applied as VATUSA's columns. */
	const columns = (form: Record<string, string>) => {
		const out: Partial<VatusaRecord> = {};
		for (const [name, value] of Object.entries(form)) {
			if (['instructor_id', 'movements', 'score', 'location', 'ots_status'].includes(name)) {
				(out as Record<string, unknown>)[name] = Number(value);
			} else if (name === 'duration' && /^\d{2}:\d{2}$/.test(value)) {
				out.duration = `${value}:00`;
			} else if (name === 'session_date' && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(value)) {
				out.session_date = `${value}:00`;
			} else {
				(out as Record<string, unknown>)[name] = value;
			}
		}
		return out;
	};

	function work(call: RecordsCall): Response {
		if (call.verb === 'list') {
			return Response.json({ data: saved.get(call.cid!) ?? [], testing: false });
		}
		if (call.verb === 'facility') {
			const all = [...saved.values()].flat().filter((r) => r.facility_id === facility);
			return Response.json({ data: all, testing: false });
		}
		if (call.verb === 'file') {
			if (call.test) return ok({ id: null }, true);
			const id = nextId++;
			const list = saved.get(call.cid!) ?? [];
			list.push(record(call.cid!, { ...columns(call.form), id }));
			saved.set(call.cid!, list);
			call.saved = true;
			return ok({ id });
		}
		const found = find(call.id!);
		if (!found) return Response.json({ data: { msg: 'Record not found' } }, { status: 404 });
		if (call.verb === 'update') {
			found.list[found.index] = { ...found.list[found.index], ...columns(call.form) };
		} else {
			found.list.splice(found.index, 1);
		}
		call.saved = true;
		return ok({});
	}

	function answerWith(answer: RecordsAnswer, init?: RequestInit): Promise<Response> {
		if (answer === 'no-id') return Promise.resolve(ok({ id: null }));
		if (typeof answer === 'object' && 'error' in answer) {
			return Promise.resolve(Response.json({ data: { status: 'error', msg: answer.error } }));
		}
		if (typeof answer === 'object') {
			return Promise.resolve(
				Response.json({ data: { msg: answer.refuse } }, { status: answer.status ?? 403 })
			);
		}
		return failWith(answer, { data: { msg: 'Internal error' } }, init);
	}

	const fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = new URL(String(input));
		const method = init?.method ?? 'GET';
		const user = url.pathname.match(/^\/v2\/user\/([^/]+)\/training\/(records?)$/);
		const byId = url.pathname.match(/^\/v2\/training\/record\/(\d+)$/);
		const everyone = new RegExp(`^/v2/facility/${facility}/training/(records)$`).test(url.pathname);
		const verb: RecordsCall['verb'] =
			user?.[2] === 'records' && method === 'GET'
				? 'list'
				: everyone && method === 'GET'
					? 'facility'
					: user?.[2] === 'record' && method === 'POST'
						? 'file'
						: byId && method === 'PUT'
							? 'update'
							: byId && method === 'DELETE'
								? 'delete'
								: 'other';
		const call: RecordsCall = {
			verb,
			method,
			cid: user ? decodeURIComponent(user[1]) : null,
			id: byId ? Number(byId[1]) : null,
			apikey: url.searchParams.get('apikey'),
			test: url.searchParams.get('test') === '1',
			form: Object.fromEntries(new URLSearchParams(String(init?.body ?? ''))),
			saved: false
		};
		calls.push(call);

		if (verb === 'other') {
			return Response.json(
				{ data: { msg: `The fake does not serve ${method} ${url.pathname}` } },
				{ status: 404 }
			);
		}
		const target = call.cid ?? String(call.id);
		const instead = answers.findLast(
			(a) => a.verb === verb && (a.target === undefined || a.target === target)
		);
		if (instead) return answerWith(instead.answer, init);
		return work(call);
	};

	return {
		origin: VATUSA_URL,
		fetch,
		calls,

		/** The records saved for a student now. */
		records: (cid: string): VatusaRecord[] => [...(saved.get(cid) ?? [])],

		/** Each call of one verb, in order. */
		sent: (verb: RecordVerb) => calls.filter((call) => call.verb === verb),

		/**
		 * From now on, answer `verb` with `answer` instead: for one student's CID
		 * (list, file) or one record's id (update, delete) when `target` is given.
		 * The latest given wins.
		 */
		answer(verb: RecordVerb, answer: RecordsAnswer, target?: string | number) {
			answers.push({ verb, answer, target: target === undefined ? undefined : String(target) });
		}
	} satisfies FakeService & Record<string, unknown>;
}
