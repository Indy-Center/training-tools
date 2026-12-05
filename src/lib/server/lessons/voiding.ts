/**
 * Voiding a gradesheet: who may, what is asked, and saving it. The one code
 * that writes a gradesheet's `void…` columns. Deleting its record on VATUSA is
 * `./vatusa-delete`'s; the page and the action are
 * `/gradesheets/[id]`'s.
 *
 * A voided gradesheet stays, counting towards nothing. The request is judged
 * again without it (`rejudged()` in `$lib/passing`): what it has passed and
 * each lesson's result follow; its next lesson plan and the card are not
 * touched, and it can't be undone.
 */
import type { StoredLine } from '$lib/db/schema/gradesheets';
import type { LessonResult } from '$lib/passing';
import type { Database } from '$lib/server/db';
import { isTrainingAdmin } from '$lib/utils/permissions';
import { saveRejudged } from './rejudging';

type Session = NonNullable<App.Locals['session']>;

export const VOID_NOT_ADMIN = 'Only a training admin can void a gradesheet.';

/** Whether the signed-in member may void: a training admin, and no one else (a 403). */
export type VoidAccess = { ok: true } | { ok: false; status: 403; message: string };

export function voidAccess(session: Session): VoidAccess {
	return isTrainingAdmin(session.roles)
		? { ok: true }
		: { ok: false, status: 403, message: VOID_NOT_ADMIN };
}

/** What the dialog asked, as the form sent it. */
export type VoidAnswers = { what: string; why: string };

export type VoidChecked =
	| { ok: true; wrongStudent: boolean; reason: string }
	| { ok: false; errors: { what?: string; why?: string } };

/** What was wrong and why: both required. */
export function checkVoid(answers: VoidAnswers): VoidChecked {
	const errors: { what?: string; why?: string } = {};
	if (answers.what !== 'student' && answers.what !== 'other') errors.what = 'Choose one.';
	const reason = answers.why.trim();
	if (!reason) errors.why = 'Say why.';
	if (errors.what || errors.why) return { ok: false, errors };
	return { ok: true, wrongStudent: answers.what === 'student', reason };
}

/**
 * Save a void made from `revision`: the gradesheet marked, the request's
 * passes and the other lessons' results, all in one step, by the guarded
 * write a correction shares (`saveRejudged()` in `./rejudging`): each only
 * while the gradesheet is still at that revision and not voided, and the
 * request at the revision its passes were read at. A gradesheet or a request
 * written since (`saved: false`) is left as it is, with nothing written. The
 * revision goes up, so a correction opened before is refused.
 */
export async function saveVoid(
	db: Database,
	input: {
		id: string;
		revision: number;
		byCid: string;
		wrongStudent: boolean;
		reason: string;
		lessonPasses: Record<string, string>;
		/**
		 * The request's revision when its passes were read; the write is refused if
		 * it has moved. Null for a gradesheet of a course the request has left: the
		 * request is neither guarded nor written.
		 */
		enrollmentRevision: number | null;
		/** The other lessons' results where they changed, by gradesheet id. */
		results: Record<string, LessonResult>;
		/** The other lessons' lines where a hidden one is shown (`rejudgeRequest()`'s `shown`). */
		shown?: Record<string, StoredLine[]>;
		/** Whether VATUSA is being sent to: another lesson's changed result then puts its record behind. */
		vatusaLive: boolean;
	},
	now: Date
): Promise<{ saved: boolean }> {
	return saveRejudged(
		db,
		{
			id: input.id,
			revision: input.revision,
			set: {
				voidedAt: now,
				voidedByCid: input.byCid,
				voidWrongStudent: input.wrongStudent,
				voidReason: input.reason,
				// A correction VATUSA was behind on is owed no longer: its record goes.
				vatusaUpdateSince: null
			},
			enrollment:
				input.enrollmentRevision === null
					? null
					: { revision: input.enrollmentRevision, lessonPasses: input.lessonPasses },
			results: input.results,
			shown: input.shown,
			vatusaLive: input.vatusaLive
		},
		now
	);
}
