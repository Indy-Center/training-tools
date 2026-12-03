/**
 * Voiding a gradesheet: who may, what is asked, and saving it. The one code
 * that writes a gradesheet's `void…` columns. Deleting its record on VATUSA is
 * `./vatusa-delete`'s; the page and the action are
 * `/gradesheets/[id]`'s.
 *
 * A voided gradesheet stays, counting towards nothing. Voiding recalculates
 * what the request has passed and each lesson's result; the request's next
 * lesson plan and the card are not touched, and it can't be undone.
 */
import { and, eq, isNull, sql } from 'drizzle-orm';
import { enrollmentsTable } from '$lib/db/schema/enrollments';
import { gradesheetsTable } from '$lib/db/schema/gradesheets';
import { standing, type FiledLesson, type LessonResult } from '$lib/passing';
import type { Database } from '$lib/server/db';
import { isTrainingAdmin } from '$lib/utils/permissions';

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
 * What voiding a lesson changes for the request: the plans it has passed, and
 * each lesson's result, worked out afresh (`standing`) over the other lessons
 * filed. A pass only the voided lesson earned is lost; an entry of the
 * passes that no gradesheet of the request earned stays. `filed` holds the
 * lessons not yet voided, the one being voided among them.
 */
export function recalculatedWithout(
	filed: readonly FiledLesson[],
	voidedId: string,
	passes: Record<string, string>
): { passes: Record<string, string>; results: Record<string, LessonResult> } {
	const lessons = filed.filter((lesson) => lesson.id !== voidedId);
	const { results, passedBy } = standing(lessons);
	const ids = new Set(filed.map((lesson) => lesson.id));
	const kept = Object.fromEntries(Object.entries(passes).filter(([, by]) => !ids.has(by)));
	return { passes: { ...kept, ...passedBy }, results };
}

/**
 * Save a void made from `revision`: the gradesheet marked, the request's
 * passes and the other lessons' results, all in one step (a batch, which D1
 * runs as one transaction), each only while the gradesheet is still at that
 * revision and not voided. A gradesheet changed since (`saved: false`) is
 * left as it is, with nothing written. The revision goes up, so a correction
 * opened before is refused.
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
		/** The request's revision when its passes were read; the write is refused if it has moved. */
		enrollmentRevision: number;
		/** The other lessons' results where they changed, by gradesheet id. */
		results: Record<string, LessonResult>;
	},
	now: Date
): Promise<{ saved: boolean }> {
	const open = and(
		eq(gradesheetsTable.id, input.id),
		eq(gradesheetsTable.revision, input.revision),
		isNull(gradesheetsTable.voidedAt)
	)!;
	const owner = await db.query.gradesheetsTable.findFirst({
		columns: { enrollmentId: true },
		where: eq(gradesheetsTable.id, input.id)
	});
	if (!owner) return { saved: false };
	// The request is still as its passes were read: a filing or a correction
	// that landed since is not written over.
	const requestAtRevision = and(
		eq(enrollmentsTable.id, owner.enrollmentId),
		eq(enrollmentsTable.revision, input.enrollmentRevision)
	)!;
	const stillOpen = sql`exists (select 1 from ${gradesheetsTable} where ${open})`;
	// The request's write below went in: it is a revision on, with these passes.
	const requestWritten = sql`exists (select 1 from ${enrollmentsTable} where ${and(
		eq(enrollmentsTable.id, owner.enrollmentId),
		eq(enrollmentsTable.revision, input.enrollmentRevision + 1),
		eq(enrollmentsTable.lessonPasses, input.lessonPasses)
	)})`;

	const [, ...rest] = (await db.batch([
		db
			.update(enrollmentsTable)
			.set({
				lessonPasses: input.lessonPasses,
				revision: sql`${enrollmentsTable.revision} + 1`,
				updatedAt: now
			})
			.where(and(requestAtRevision, stillOpen)),
		...Object.entries(input.results).map(([id, result]) =>
			db
				.update(gradesheetsTable)
				.set({ result })
				.where(and(eq(gradesheetsTable.id, id), stillOpen, requestWritten))
		),
		db
			.update(gradesheetsTable)
			.set({
				voidedAt: now,
				voidedByCid: input.byCid,
				voidWrongStudent: input.wrongStudent,
				voidReason: input.reason,
				revision: sql`${gradesheetsTable.revision} + 1`,
				// A correction VATUSA was behind on is owed no longer: its record goes.
				vatusaUpdateSince: null
			})
			.where(and(open, requestWritten))
			.returning({ id: gradesheetsTable.id })
	] as unknown as Parameters<Database['batch']>[0])) as readonly unknown[];
	const saved = rest[rest.length - 1] as { id: string }[];
	return { saved: saved.length > 0 };
}
