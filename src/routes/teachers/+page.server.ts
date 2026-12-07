import { canManageTeachers } from '$lib/utils/permissions';
import { requireRole } from '$lib/server/guards';
import { getPeople } from '$lib/server/roster';
import {
	assignmentsFor,
	getAllCurrentQualifications,
	getAssignedEnrollments,
	readTeachers,
	requestReads
} from '$lib/server/teachers';
import { CREDENTIAL_KINDS } from '$lib/certifications';
import { QUALIFICATION_CREDENTIALS, slotSummary } from '$lib/teachers';
import type { PageServerLoad } from './$types';

/** Certifications first, then endorsements, so the table can head each group. */
const CREDENTIALS = CREDENTIAL_KINDS.flatMap((kind) =>
	QUALIFICATION_CREDENTIALS.filter((credential) => credential.kind === kind).map((credential) => ({
		code: credential.code,
		name: credential.name,
		kind
	}))
);

/**
 * The teacher roster, for training admins (`training:teachers:manage`) only.
 *
 * `hooks.server.ts` proves a session; the role is checked here. There are no
 * actions on this route — `/teachers/{cid}` gates its own.
 */
export const load: PageServerLoad = async ({ locals, platform }) => {
	requireRole(locals, canManageTeachers);

	const [{ teachers, failed }, people, qualifications, enrollments] = await Promise.all([
		// Their initials are identity's; while it can't be asked they show none.
		readTeachers(locals.db, requestReads({ locals, platform })),
		getPeople(locals.db),
		getAllCurrentQualifications(locals.db),
		getAssignedEnrollments(locals.db)
	]);

	const rows = teachers.map((teacher) => {
		const person = people.get(teacher.cid);
		const assignments = assignmentsFor(teacher, enrollments);
		const levels = qualifications.get(teacher.cid);

		return {
			cid: teacher.cid,
			name: person?.name ?? teacher.cid,
			rating: person?.rating ?? null,
			roles: teacher.roles,
			status: teacher.status,
			// A former teacher's own pair, though its cards may be a current teacher's now.
			initials: teacher.labelInitials,
			availability: teacher.availability,
			onRoster: teacher.removedAt === null,
			removedAt: teacher.removedAt,
			assigned: assignments.students.length,
			slots: slotSummary({
				status: teacher.status,
				studentSlots: teacher.studentSlots,
				inTraining: assignments.inTraining
			}),
			// In the columns' order.
			levels: Object.fromEntries(
				CREDENTIALS.map((credential) => [credential.code, levels?.get(credential.code) ?? null])
			)
		};
	});

	const current = rows.filter((row) => row.onRoster).sort((a, b) => a.name.localeCompare(b.name));

	return {
		credentials: CREDENTIALS,
		current,
		former: rows
			.filter((row) => !row.onRoster)
			.sort((a, b) => (b.removedAt?.getTime() ?? 0) - (a.removedAt?.getTime() ?? 0)),
		// Some teacher's initials couldn't be read from identity: the page says so.
		initialsUnread: failed.length > 0
	};
};
