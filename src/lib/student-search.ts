/**
 * A list of students searched by name or CID, as the box above it filters
 * them: any part of either, whatever the case. A blank search lists everyone,
 * in the order given.
 */
export function searchStudents<T extends { name: string; cid: string }>(
	students: readonly T[],
	query: string
): T[] {
	const wanted = query.trim().toLowerCase();
	if (!wanted) return [...students];
	return students.filter((student) =>
		`${student.name} ${student.cid}`.toLowerCase().includes(wanted)
	);
}
