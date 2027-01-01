import { fail, type RequestEvent } from '@sveltejs/kit';
import { toastFromServer } from '@indy-center/centerline-svelte';
import type { Teacher } from '$lib/db/schema/teachers';
import { displayName, type User } from '$lib/user';
import { getPeople } from '$lib/server/roster';
import { notifyInBackground } from '$lib/server/notify';
import { capacityNotice, teacherLabel, updateTeacherProfile } from '$lib/server/teachers';
import { validateTeacherProfile } from '$lib/teachers';

/**
 * Save a teacher's availability, slots and message to students from a posted
 * form: the one save behind `/teach` (the teacher's own) and
 * `/teachers/[cid]` (theirs, or a training admin's). The caller has already
 * decided who is asking and whose row it is.
 */
export async function saveTeacherProfile(
	event: Pick<RequestEvent, 'locals' | 'request' | 'platform' | 'cookies'>,
	teacher: Teacher & { initials: string | null; labelInitials?: string | null },
	by: User
) {
	if (teacher.removedAt !== null) {
		return fail(400, { profileError: 'No longer on the teacher roster.' });
	}

	const data = await event.request.formData();
	const validation = validateTeacherProfile({
		availability: data.get('availability') ?? '',
		studentSlots: data.get('studentSlots') ?? '',
		studentMessage: data.get('studentMessage') ?? ''
	});
	if (!validation.ok) return fail(400, { profileErrors: validation.errors });

	let changes;
	try {
		changes = await updateTeacherProfile(event.locals.db, teacher, validation.values, by.cid);
	} catch (err) {
		console.error('[training-tools] updateTeacherProfile failed', err);
		return fail(500, { profileError: 'Could not save. Try again.' });
	}

	const people = await getPeople(event.locals.db);
	const notice = capacityNotice({
		teacher: teacherLabel(teacher, people.get(teacher.cid)),
		changedBy: displayName(by),
		changes
	});
	if (notice) notifyInBackground(event.platform, notice);

	toastFromServer(event.cookies, 'success', 'Availability and slots saved.');
	return { profileSaved: true };
}
