import { and, eq, isNull } from 'drizzle-orm';
import type { Database } from '$lib/server/db';
import {
	enrollmentsTable,
	NOTIFICATION_PREFERENCES,
	type Enrollment,
	type NotificationPreference
} from '$lib/db/schema/enrollments';
import { mayEditAvailability, validateAvailability } from '$lib/enrollment';
import { NOTIFICATION_LABELS } from '$lib/enrollment-status';
import { isInRestoreWindow } from '$lib/roster-removal';
import { teacherNamed } from '$lib/teachers';
import { SITE_URL } from '$lib/config';
import { logRequestEvent } from '$lib/server/activity';
import { adf } from '$lib/server/jira/enrollment';
import { JIRA_FIELDS, JIRA_NOTIFICATION_OPTIONS } from '$lib/server/jira/fields';
import { updateIssueFields } from '$lib/server/jira/progress';
import { notifyDirect, type DirectNotice } from '$lib/server/notify';
import { getPeople } from '$lib/server/roster';
import { readTeachers, type IdentityReads } from '$lib/server/teachers';
import { note, onCard } from './completion';

/**
 * Editing a request's availability, for the student on `/` and for training
 * admins (`/waitlist`, and a request's own page). Free text, required, 1,000
 * characters, from the waitlist until training ends.
 *
 * Like every step on a card, the card is written first and read back onto the
 * row (`onCard()`); Jira refusing leaves everything as it was. A request not
 * filed yet has the row alone, and the filing carries it. Two people saving at
 * once: the last save wins. The assigned teacher is told by Discord message of
 * the new text, old and new not compared, and of a changed contact; saving the
 * same text and contact tells nobody.
 */

/** What an action says of a request that is paused, closed, or past training. */
export const AVAILABILITY_CLOSED = 'That request is no longer open. Reload the page.';

/**
 * Who is saving: the student themselves, or a training admin or the request's
 * teacher (named on the card). `cid` lets a teacher who is also an admin be
 * recognised as the one who would be told.
 */
export type AvailabilityActor =
	{ kind: 'student' } | { kind: 'admin' | 'teacher'; name: string; cid?: string };

/** Contact's refusal. */
export const CONTACT_CHOICES = 'Choose Discord or Email.';

export type AvailabilityResult =
	| {
			ok: true;
			/** False when the text was already what the request has. */
			changed: boolean;
			/** The teacher's name, when they were messaged. */
			told: string | null;
	  }
	| { ok: false; status: 400 | 404 | 502; message: string };

/** What the person who saved is told: whose it is (an admin's view), and who was messaged. */
export function availabilitySaved(student: string | null, told: string | null): string {
	const saved = student ? `${student}’s availability is saved.` : 'Saved.';
	return told ? `${saved} ${told} has been told.` : saved;
}

/** What the teacher is sent. */
export function availabilityMessage(input: {
	student: string;
	/** The new text; null when only the contact changed. */
	availability: string | null;
	/** The new way they are contacted, when it changed. */
	contact?: NotificationPreference | null;
	actor: AvailabilityActor;
	link?: string;
}): DirectNotice {
	const { student, availability, contact, actor, link } = input;
	const contactLine = contact
		? `${student} now prefers to be contacted by ${NOTIFICATION_LABELS[contact]}.`
		: null;
	const changed =
		availability === null
			? null
			: actor.kind !== 'student'
				? `${actor.name} changed when ${student} can train. You are their teacher.`
				: `${student} changed when they can train. You are their teacher.`;
	return {
		title:
			availability === null ? `${student}’s contact changed` : `${student}’s availability changed`,
		summary: [changed, contactLine].filter(Boolean).join(' '),
		link,
		fields: availability === null ? [] : [{ label: 'Availability', value: availability }]
	};
}

export async function saveAvailability(
	db: Database,
	env: Partial<Env> | undefined,
	enrollment: Enrollment,
	input: unknown,
	actor: AvailabilityActor,
	reads: IdentityReads,
	/** How they are contacted, when it is being edited too: `discord` or `email`; empty or left out, as it is. */
	contactInput?: unknown
): Promise<AvailabilityResult> {
	if (enrollment.withdrawnAt || isInRestoreWindow(enrollment) || !mayEditAvailability(enrollment)) {
		return { ok: false, status: 404, message: AVAILABILITY_CLOSED };
	}

	const typed = validateAvailability(input);
	if (!typed.ok) return { ok: false, status: 400, message: typed.error };
	const availability = typed.value;

	let contact: NotificationPreference | null = null;
	if (contactInput !== undefined && contactInput !== null && contactInput !== '') {
		if (!(NOTIFICATION_PREFERENCES as readonly unknown[]).includes(contactInput)) {
			return { ok: false, status: 400, message: CONTACT_CHOICES };
		}
		contact = contactInput as NotificationPreference;
	}

	const availabilityChanged = availability !== (enrollment.availability?.trim() ?? null);
	const contactChanged = contact !== null && contact !== enrollment.notificationPreference;
	if (!availabilityChanged && !contactChanged) {
		return { ok: true, changed: false, told: null };
	}

	if (enrollment.jiraIssueKey) {
		const what =
			availabilityChanged && contactChanged
				? 'Availability and contact'
				: contactChanged
					? 'Contact'
					: 'Availability';
		const result = await onCard(
			db,
			env,
			enrollment,
			'edit availability',
			async (config, key) => {
				await updateIssueFields(config, key, {
					...(availabilityChanged ? { [JIRA_FIELDS.availability]: adf(availability) } : {}),
					...(contactChanged
						? { [JIRA_FIELDS.notificationPreference]: { id: JIRA_NOTIFICATION_OPTIONS[contact!] } }
						: {})
				});
				if (actor.kind !== 'student') await note(config, key, `${what} edited by ${actor.name}.`);
			},
			reads
		);
		if (!result.ok) return { ok: false, status: 502, message: result.message };
	} else {
		await db
			.update(enrollmentsTable)
			.set({
				...(availabilityChanged ? { availability } : {}),
				...(contactChanged ? { notificationPreference: contact! } : {})
			})
			.where(and(eq(enrollmentsTable.id, enrollment.id), isNull(enrollmentsTable.withdrawnAt)));
	}

	// A line of the student's log: that it changed and who changed it, never the text.
	const by = actor.kind === 'student' ? enrollment.cid : actor.cid;
	if (availabilityChanged && by) {
		await logRequestEvent(db, {
			cid: enrollment.cid,
			event: 'request.availability',
			actor: by,
			note: enrollment.course
		});
	}

	return {
		ok: true,
		changed: true,
		told: await tellTeacher(
			db,
			env,
			reads,
			enrollment,
			availabilityChanged ? availability : null,
			contactChanged ? contact : null,
			actor
		)
	};
}

/** Message the request's assigned teacher; never throws. Their name if it was queued. */
async function tellTeacher(
	db: Database,
	env: Partial<Env> | undefined,
	reads: IdentityReads,
	enrollment: Enrollment,
	availability: string | null,
	contact: NotificationPreference | null,
	actor: AvailabilityActor
): Promise<string | null> {
	if (!enrollment.teacher?.trim()) return null;
	try {
		const [{ teachers }, people] = await Promise.all([readTeachers(db, reads), getPeople(db)]);
		const teacher = teacherNamed(enrollment, 'teacher', teachers);
		if (!teacher) {
			console.warn(
				`[training-tools] availability: nobody to tell for the card's teacher "${enrollment.teacher}"`
			);
			return null;
		}
		// Not told of their own change, as a teacher or as an admin who is the teacher.
		if (actor.kind === 'teacher' || (actor.kind !== 'student' && actor.cid === teacher.cid)) {
			return null;
		}
		const outcome = await notifyDirect(
			env,
			teacher.cid,
			availabilityMessage({
				student: people.get(enrollment.cid)?.name ?? enrollment.submittedName,
				availability,
				contact,
				actor,
				link: enrollment.jiraIssueKey
					? `${SITE_URL}/students/${enrollment.cid}/enrollments/${enrollment.jiraIssueKey}`
					: undefined
			})
		);
		// Never their CID: the student's page doesn't show one. Someone with no name is not named.
		return outcome === 'sent' ? (people.get(teacher.cid)?.name ?? teacher.initials ?? null) : null;
	} catch (err) {
		console.error('[training-tools] availability: telling the teacher failed', err);
		return null;
	}
}
