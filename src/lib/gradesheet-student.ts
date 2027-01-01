/**
 * Whether a request's student is a gradesheet student: the request has kept a
 * course edition. This is the one place that decides it; the edition is kept
 * by `$lib/server/enrollments/edition.ts` and read with `getKeptEdition()`
 * there.
 */
export function isGradesheetStudent(enrollment: { editionId: string | null }): boolean {
	return enrollment.editionId !== null;
}
