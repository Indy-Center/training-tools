import type { Database } from '$lib/server/db';
import { rosterMembersTable } from '$lib/db/schema/roster';
import { CREDENTIALS } from '$lib/certifications';
import { groupsPanel, planGroups, type GroupsInput, type PanelGroup } from '$lib/groups';
import { getPeople, readRoster } from '$lib/server/roster';
import {
	assignmentsFor,
	getAssignedEnrollments,
	identityReads,
	readTeachers
} from '$lib/server/teachers';
import type { GroupsAnswer } from '$rpc';

/**
 * What `TrainingRpc.getGroups()` answers: the credential and teacher groups
 * (`$lib/groups.ts`), from the roster `getRoster()` serves, the teacher roster
 * and their assignments, and identity's preferred names and initials.
 */
export async function readGroups(
	db: Database,
	env: Partial<Env> | undefined
): Promise<GroupsAnswer> {
	return planGroups(await readGroupsInput(db, env));
}

/**
 * The same groups as `/admin` shows them: members by name, held groups with
 * why. Only this app's side: what larry made of them is in larry's logs and
 * its `getGroupStatus()`.
 */
export async function getGroupsPanel(
	db: Database,
	env: Partial<Env> | undefined
): Promise<PanelGroup[]> {
	const [input, people] = await Promise.all([readGroupsInput(db, env), getPeople(db)]);
	return groupsPanel(input, (cid) => people.get(cid)?.name || cid);
}

/**
 * Whole tables, never an `IN (...)` over CIDs (D1 allows 100 bound
 * parameters). Roster names come from the whole mirror, removed members
 * included, so a teacher's room keeps the name it was given.
 */
async function readGroupsInput(db: Database, env: Partial<Env> | undefined): Promise<GroupsInput> {
	const [roster, { teachers, failed }, enrollments, names] = await Promise.all([
		readRoster(db),
		readTeachers(db, identityReads(env)),
		getAssignedEnrollments(db),
		db
			.select({
				cid: rosterMembersTable.cid,
				firstName: rosterMembersTable.firstName,
				lastName: rosterMembersTable.lastName,
				data: rosterMembersTable.data
			})
			.from(rosterMembersTable)
	]);

	const people = new Map(names.map((row) => [row.cid, row]));
	// One failed lookup holds every teacher's group: the teacher it failed for
	// may be the older holder of a pair, and their room must not pass to the
	// newer one for the length of an outage.
	const uncertain = failed.length > 0;

	return {
		catalogue: CREDENTIALS,
		members: roster.members,
		teachers: teachers.map((teacher) => {
			const person = people.get(teacher.cid);
			return {
				cid: teacher.cid,
				initials: teacher.initials,
				sharesInitials: teacher.sharedInitials !== null,
				leftAt: teacher.removedAt,
				preferredName: teacher.preferredName,
				rosterName: person ? { first: person.firstName, last: person.lastName } : null,
				namePrivacy: person?.data.flag_nameprivacy === true,
				students: assignmentsFor(teacher, enrollments).students.map((student) => student.cid),
				nameUncertain: uncertain
			};
		})
	};
}
