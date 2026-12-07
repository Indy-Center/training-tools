/**
 * Correcting a gradesheet: who may, and saving a correction. The one code that
 * writes a gradesheet's `revision`, `correctedByCid` and `correctedAt`, and
 * the step that marks its VATUSA record as behind (`vatusaUpdateSince`);
 * sending the update is `./vatusa-update`'s. The fields are checked by
 * `$lib/gradesheet-correction`, and what passes is `$lib/passing`'s.
 *
 * A correction changes any field but the student and the lesson plan. The
 * request is judged again (`rejudged()` in `$lib/passing`): what it has passed
 * and each lesson's result follow; its next lesson plan and the card are not
 * touched.
 */
import { and, eq, isNull, sql } from 'drizzle-orm';
import { CLOSED_ENROLLMENT_STATUSES } from '$lib/db/schema/enrollments';
import { gradesheetsTable, type Gradesheet, type StoredLine } from '$lib/db/schema/gradesheets';
import type { LessonResult } from '$lib/passing';
import type { Database } from '$lib/server/db';
import { getEnrollment } from '$lib/server/enrollments';
import { getActiveTeacher } from '$lib/server/teachers';
import { isTrainingAdmin } from '$lib/utils/permissions';
import { gradesheetReader } from './gradesheets';
import { saveRejudged } from './rejudging';
import { voidAccess } from './voiding';

export const CORRECTION_STALE =
	'This gradesheet was changed since you opened it. Reload to see it.';
export const CORRECTION_LATER_FILED =
	'A later gradesheet is filed, so only a training admin can correct this one.';
export const CORRECTION_CLOSED =
	'This request is closed, so only a training admin can correct its gradesheets.';

export const CORRECTION_VOIDED = "A voided gradesheet can't be corrected.";

type Session = NonNullable<App.Locals['session']>;

type Corrected = Pick<
	Gradesheet,
	| 'id'
	| 'enrollmentId'
	| 'teacherCid'
	| 'filedAt'
	| 'voidedAt'
	| 'cid'
	| 'course'
	| 'voidWrongStudent'
>;

/**
 * Whether the signed-in member may correct a gradesheet: a training admin
 * always; its teacher while they are on the teacher roster, until a later
 * gradesheet is filed for the request, and while the request is open. Never
 * a voided one: they get a 403 with why. Anyone else gets the 404 an unknown
 * gradesheet gets. A teacher who may not, now, gets a 403 with why.
 */
export type CorrectionAccess =
	{ ok: true } | { ok: false; status: 404 } | { ok: false; status: 403; message: string };

export async function correctionAccess(
	db: Database,
	session: Session,
	sheet: Corrected
): Promise<CorrectionAccess> {
	const voided = { ok: false, status: 403, message: CORRECTION_VOIDED } as const;
	if (isTrainingAdmin(session.roles)) return sheet.voidedAt ? voided : { ok: true };
	if (sheet.teacherCid !== session.user.cid) return { ok: false, status: 404 };
	if (!(await getActiveTeacher(db, session.user.cid))) return { ok: false, status: 404 };
	// The filing teacher is no exception to who may read it (0056): without the
	// course's qualification the gradesheet is a 404, and so is correcting it.
	if (!(await gradesheetReader(db, session, sheet))) return { ok: false, status: 404 };
	if (sheet.voidedAt) return voided;

	const request = await getEnrollment(db, sheet.enrollmentId);
	if (!request || (CLOSED_ENROLLMENT_STATUSES as readonly string[]).includes(request.status)) {
		return { ok: false, status: 403, message: CORRECTION_CLOSED };
	}
	const later = await db.query.gradesheetsTable.findFirst({
		columns: { id: true },
		where: and(
			eq(gradesheetsTable.enrollmentId, sheet.enrollmentId),
			isNull(gradesheetsTable.voidedAt),
			sql`${gradesheetsTable.filedAt} > ${sheet.filedAt.getTime()}`
		)
	});
	return later ? { ok: false, status: 403, message: CORRECTION_LATER_FILED } : { ok: true };
}

/**
 * What the signed-in member may do on a gradesheet's page beyond reading it,
 * in one place: the page's load sends it whole, and its header shows each
 * action in `actions` (a later action, such as Void, adds its field here
 * and its button there). `note` says why the teacher who filed it can't
 * correct it any more, when that is the reason.
 */
export type GradesheetActions = {
	correct: string | null;
	/** Whether the page offers Void: a training admin, on a gradesheet not voided. */
	void: boolean;
	note: string | null;
};

export async function gradesheetActions(
	db: Database,
	session: Session,
	sheet: Corrected
): Promise<GradesheetActions> {
	const access = await correctionAccess(db, session, sheet);
	const mayVoid = voidAccess(session).ok && !sheet.voidedAt;
	if (access.ok) return { correct: `/gradesheets/${sheet.id}/correct`, void: mayVoid, note: null };
	return {
		correct: null,
		void: mayVoid,
		note: access.status === 403 && access.message === CORRECTION_LATER_FILED ? access.message : null
	};
}

/** What a correction saves on the gradesheet. */
export type CorrectedValues = Pick<
	Gradesheet,
	| 'lines'
	| 'startedAt'
	| 'durationMinutes'
	| 'location'
	| 'scenarioName'
	| 'difficulty'
	| 'position'
	| 'generalComments'
	| 'result'
>;

/**
 * Save a correction made from `revision`: the gradesheet's fields, who
 * corrected and when, the request's passes and the other lessons' results,
 * all in one step, by the guarded write a void shares (`saveRejudged()` in
 * `./rejudging`): each only while the gradesheet is still at that revision
 * and the request at the revision its passes were read at. A gradesheet or a
 * request written since (`saved: false`) is left as it is, with nothing
 * written.
 *
 * `vatusaOwed` marks its VATUSA record as behind, from now unless it already
 * was; `vatusaLive` lets another lesson whose result changes be marked too.
 */
export async function saveCorrection(
	db: Database,
	input: {
		id: string;
		revision: number;
		byCid: string;
		values: CorrectedValues;
		/** The passes to keep, and the request's revision when they were worked out from it. */
		enrollment: { lessonPasses: Record<string, string>; revision: number } | null;
		/** The other lessons' results where they changed, by gradesheet id. */
		results: Record<string, LessonResult>;
		/** The other lessons' lines where a hidden one is shown (`rejudgeRequest()`'s `shown`). */
		shown?: Record<string, StoredLine[]>;
		vatusaOwed: boolean;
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
				...input.values,
				correctedByCid: input.byCid,
				correctedAt: now,
				...(input.vatusaOwed
					? {
							vatusaUpdateSince: sql`coalesce(${gradesheetsTable.vatusaUpdateSince}, ${now.getTime()})`
						}
					: {})
			},
			enrollment: input.enrollment,
			results: input.results,
			shown: input.shown,
			vatusaLive: input.vatusaLive
		},
		now
	);
}
