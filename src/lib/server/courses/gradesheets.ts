/**
 * The gradesheets switch: whether a course's lessons are graded with
 * gradesheets. Off until a training admin switches it on, on
 * `/stats/courses/[code]`.
 *
 * This is the one place that reads or writes `course_gradesheets`.
 */
import { eq } from 'drizzle-orm';
import type { Database } from '$lib/server/db';
import { courseGradesheetsTable } from '$lib/db/schema/courses';
import { activityInsert } from '$lib/server/activity';
import { CmsError } from '$lib/server/cms';
import { getCurrentEdition, type CourseEdition } from '$lib/server/cms/courseware';
import { findCourse, type Course } from '$lib/courses';
import { CMS_UNREADABLE, NO_PUBLISHED_EDITION } from '$lib/gradesheets-switch';

/**
 * The course with this code, when it can have gradesheets: any course but one
 * staff only put on a card by hand (Custom Training), which has no edition.
 */
export function findGradesheetsCourse(code: string): Course | undefined {
	const course = findCourse(code);
	return course && !course.boardOnly ? course : undefined;
}

/** Whether the course is switched on for gradesheets. A course never switched is off. */
export async function isGradesheetsOn(db: Database, code: string): Promise<boolean> {
	const [row] = await db
		.select({ switchedOn: courseGradesheetsTable.switchedOn })
		.from(courseGradesheetsTable)
		.where(eq(courseGradesheetsTable.course, code));
	return row?.switchedOn ?? false;
}

/**
 * What stands between the course and its switch being offered: nothing
 * (`ready`), no published edition, or a CMS that can't be read with no copy
 * kept, when nobody can tell.
 */
export type EditionState = 'ready' | 'no-edition' | 'cms-unreadable';

type EditionRead =
	| { state: 'ready'; edition: CourseEdition }
	| { state: 'no-edition' }
	| { state: 'cms-unreadable' };

async function readCurrentEdition(
	env: Partial<Env> | undefined,
	db: Database,
	code: string,
	now: Date
): Promise<EditionRead> {
	try {
		const edition = await getCurrentEdition(env, db, code, now);
		return edition ? { state: 'ready', edition } : { state: 'no-edition' };
	} catch (err) {
		if (!(err instanceof CmsError)) throw err;
		console.error(`[training-tools] the current edition of ${code} could not be read`, err);
		return { state: 'cms-unreadable' };
	}
}

/** The course's current edition's number, for the course list: null with none or none readable. */
export async function getCurrentEditionNumber(
	env: Partial<Env> | undefined,
	db: Database,
	code: string,
	now: Date
): Promise<{ state: EditionState; number: number | null }> {
	const read = await readCurrentEdition(env, db, code, now);
	return { state: read.state, number: read.state === 'ready' ? read.edition.version.number : null };
}

/** Whether the course's current edition can be read, for the page that offers the switch. */
export async function getEditionState(
	env: Partial<Env> | undefined,
	db: Database,
	code: string,
	now: Date
): Promise<EditionState> {
	return (await readCurrentEdition(env, db, code, now)).state;
}

export type SwitchResult =
	{ ok: true; changed: boolean } | { ok: false; status: 409 | 503; message: string };

/**
 * Switch the course on or off, as `actor` (a CID).
 *
 * Switching on is refused while the course has no published edition, while a
 * point of its current edition's scale has no number, and while the CMS can't
 * be read and no copy is kept. Switching off is never refused, and never asks
 * the CMS.
 *
 * The last save wins: nothing checks what the switch was when the page was
 * drawn. A save that asks for what the switch already is changes nothing, and
 * leaves who changed it and when as they were.
 */
export async function setGradesheets(
	env: Partial<Env> | undefined,
	db: Database,
	input: { code: string; on: boolean; actor: string; now: Date }
): Promise<SwitchResult> {
	const { code, on, actor, now } = input;

	if (on) {
		const read = await readCurrentEdition(env, db, code, now);
		if (read.state === 'cms-unreadable') {
			return { ok: false, status: 503, message: CMS_UNREADABLE };
		}
		if (read.state === 'no-edition') {
			return { ok: false, status: 409, message: NO_PUBLISHED_EDITION };
		}
		const { scale } = read.edition;
		if (scale?.points.some((point) => point.number === null)) {
			return {
				ok: false,
				status: 409,
				message: `${scale.name} has points with no number, so grades can't be averaged.`
			};
		}
	}

	if ((await isGradesheetsOn(db, code)) === on) return { ok: true, changed: false };

	const row = { switchedOn: on, changedBy: actor, changedAt: now };
	await db.batch([
		db
			.insert(courseGradesheetsTable)
			.values({ course: code, ...row })
			.onConflictDoUpdate({ target: courseGradesheetsTable.course, set: row }),
		activityInsert(db, {
			cid: actor,
			event: 'course.gradesheets',
			detail: { from: on ? 'off' : 'on', to: on ? 'on' : 'off', note: code },
			actor,
			at: now
		})
	]);
	return { ok: true, changed: true };
}
