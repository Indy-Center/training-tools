/**
 * Correcting a gradesheet: who may, and saving a correction. The one code that
 * writes a gradesheet's `revision`, `correctedByCid` and `correctedAt`, and
 * the step that marks its VATUSA record as behind (`vatusaUpdateSince`);
 * sending the update is `./vatusa-update`'s. The fields are checked by
 * `$lib/gradesheet-correction`, and what passes is `$lib/passing`'s.
 *
 * A correction changes any field but the student and the lesson plan. It
 * recalculates what the request has passed and each lesson's result; the
 * request's next lesson plan and the card are not touched.
 */
import { and, eq, sql } from 'drizzle-orm';
import { CLOSED_ENROLLMENT_STATUSES, enrollmentsTable } from '$lib/db/schema/enrollments';
import { gradesheetsTable, type Gradesheet } from '$lib/db/schema/gradesheets';
import { standing, type FiledLesson, type LessonResult } from '$lib/passing';
import type { Database } from '$lib/server/db';
import { getEnrollment } from '$lib/server/enrollments';
import { getActiveTeacher } from '$lib/server/teachers';
import { isTrainingAdmin } from '$lib/utils/permissions';
import { voidAccess } from './voiding';

export const CORRECTION_STALE =
	'This gradesheet was changed since you opened it. Reload to see it.';
export const CORRECTION_LATER_FILED =
	'A later gradesheet is filed, so only a training admin can correct this one.';
export const CORRECTION_CLOSED =
	'This request is closed, so only a training admin can correct its gradesheets.';

export const CORRECTION_VOIDED = "A voided gradesheet can't be corrected.";

type Session = NonNullable<App.Locals['session']>;

type Corrected = Pick<Gradesheet, 'id' | 'enrollmentId' | 'teacherCid' | 'filedAt' | 'voidedAt'>;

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
	if (sheet.voidedAt) return voided;

	const request = await getEnrollment(db, sheet.enrollmentId);
	if (!request || (CLOSED_ENROLLMENT_STATUSES as readonly string[]).includes(request.status)) {
		return { ok: false, status: 403, message: CORRECTION_CLOSED };
	}
	const later = await db.query.gradesheetsTable.findFirst({
		columns: { id: true },
		where: and(
			eq(gradesheetsTable.enrollmentId, sheet.enrollmentId),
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

/**
 * What a correction changes for the request: the plans it has passed, and
 * each lesson's result, worked out afresh (`standing`) with `corrected`
 * standing in for the lesson with its id. A pass only the corrected lesson
 * earned is lost; an entry of the passes that no gradesheet of the request
 * earned stays.
 */
export function recalculated(
	filed: readonly FiledLesson[],
	corrected: FiledLesson,
	passes: Record<string, string>
): { passes: Record<string, string>; results: Record<string, LessonResult> } {
	const lessons = filed.map((lesson) => (lesson.id === corrected.id ? corrected : lesson));
	const ids = new Set(lessons.map((lesson) => lesson.id));
	const { results, passedBy } = standing(lessons);
	const kept = Object.fromEntries(Object.entries(passes).filter(([, by]) => !ids.has(by)));
	return { passes: { ...kept, ...passedBy }, results };
}

/** What a correction saves on the gradesheet. */
export type CorrectedValues = Pick<
	Gradesheet,
	'lines' | 'startedAt' | 'durationMinutes' | 'position' | 'generalComments' | 'result'
>;

/**
 * Save a correction made from `revision`: the gradesheet's fields, who
 * corrected and when, the request's passes and the other lessons' results,
 * all in one step (a batch, which D1 runs as one transaction), each only
 * while the gradesheet is still at that revision. A gradesheet saved since
 * (`saved: false`) is left as it is, with nothing written.
 *
 * `vatusaOwed` marks its VATUSA record as behind, from now unless it already
 * was.
 */
export async function saveCorrection(
	db: Database,
	input: {
		id: string;
		revision: number;
		byCid: string;
		values: CorrectedValues;
		/** The passes to keep, and the request's revision when they were worked out from it. */
		enrollment: { lessonPasses: Record<string, string>; revision: number };
		/** The other lessons' results where they changed, by gradesheet id. */
		results: Record<string, LessonResult>;
		vatusaOwed: boolean;
	},
	now: Date
): Promise<{ saved: boolean }> {
	const atRevision = and(
		eq(gradesheetsTable.id, input.id),
		eq(gradesheetsTable.revision, input.revision)
	)!;
	const sheetOf = (id: string) =>
		db.query.gradesheetsTable.findFirst({
			columns: { enrollmentId: true },
			where: eq(gradesheetsTable.id, id)
		});
	const owner = await sheetOf(input.id);
	if (!owner) return { saved: false };
	// The request is still as its passes were read: a filing or a void that
	// landed since is not written over.
	const requestAtRevision = and(
		eq(enrollmentsTable.id, owner.enrollmentId),
		eq(enrollmentsTable.revision, input.enrollment.revision)
	)!;
	const stillAtRevision = sql`exists (select 1 from ${gradesheetsTable} where ${atRevision})`;
	// The request's write below went in: it is a revision on, with these passes.
	const requestWritten = sql`exists (select 1 from ${enrollmentsTable} where ${and(
		eq(enrollmentsTable.id, owner.enrollmentId),
		eq(enrollmentsTable.revision, input.enrollment.revision + 1),
		eq(enrollmentsTable.lessonPasses, input.enrollment.lessonPasses)
	)})`;

	const [, ...rest] = (await db.batch([
		db
			.update(enrollmentsTable)
			.set({
				lessonPasses: input.enrollment.lessonPasses,
				revision: sql`${enrollmentsTable.revision} + 1`,
				updatedAt: now
			})
			.where(and(requestAtRevision, stillAtRevision)),
		...Object.entries(input.results).map(([id, result]) =>
			db
				.update(gradesheetsTable)
				.set({ result })
				.where(and(eq(gradesheetsTable.id, id), stillAtRevision, requestWritten))
		),
		db
			.update(gradesheetsTable)
			.set({
				...input.values,
				revision: sql`${gradesheetsTable.revision} + 1`,
				correctedByCid: input.byCid,
				correctedAt: now,
				...(input.vatusaOwed
					? {
							vatusaUpdateSince: sql`coalesce(${gradesheetsTable.vatusaUpdateSince}, ${now.getTime()})`
						}
					: {})
			})
			.where(and(atRevision, requestWritten))
			.returning({ id: gradesheetsTable.id })
	] as unknown as Parameters<Database['batch']>[0])) as readonly unknown[];
	const saved = rest[rest.length - 1] as { id: string }[];
	return { saved: saved.length > 0 };
}
