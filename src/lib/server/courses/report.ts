/**
 * The reports of `$lib/course-report`, read for a page: a course's on one
 * edition, for `/stats/courses/[code]`, and one request's, for its page.
 * Training admins' alone; the route checks who is asking.
 *
 * Gradesheets are read for one course and edition, or one request, never by
 * a list of CIDs. The edition and the catalogue are read from the CMS for
 * modules, planned times, task groups' names and which plans are exams. While
 * the catalogue can't be read the report goes without task groups' names;
 * while the edition can't be (the CMS down, no copy kept) there is no report,
 * only `unreadable`, since exam lessons would count as lessons.
 */
import type { Database } from '$lib/server/db';
import type { Enrollment } from '$lib/db/schema/enrollments';
import type { Course } from '$lib/courses';
import { isGradesheetStudent } from '$lib/gradesheet-student';
import { countedLessons, courseReport, outlineOf, type Report } from '$lib/course-report';
import { CmsError } from '$lib/server/cms';
import {
	getCatalogue,
	getCurrentEdition,
	getEdition,
	type CourseEdition
} from '$lib/server/cms/courseware';
import { reportEditions, reportLessons, reportPasses } from '$lib/server/lessons/gradesheets';

/** A task needs this many students to be listed among a course's most often below. */
const MOST_OFTEN_STUDENTS = 5;

/** A CMS read, or null when the CMS can't be read and no copy is kept. */
async function orNull<T>(read: () => Promise<T | null>, what: string): Promise<T | null> {
	try {
		return await read();
	} catch (err) {
		if (!(err instanceof CmsError)) throw err;
		console.error(`[training-tools] ${what} could not be read for a report`, err);
		return null;
	}
}

async function outline(
	env: Partial<Env> | undefined,
	db: Database,
	edition: CourseEdition,
	now: Date
) {
	return outlineOf(edition, await orNull(() => getCatalogue(env, db, now), 'the catalogue'));
}

/** An edition the course's report may be for. */
export type ReportEdition = { id: string; label: string };

/**
 * A course's report on one edition: `asked` (its id, from the page's
 * picker) when it is one of the editions offered, else the current one, else
 * the newest with gradesheets. Offered: the editions with gradesheets, and
 * the current one. `report` is null while the edition has none that count,
 * and while it can't be read (`unreadable`).
 */
export async function readCourseReport(
	env: Partial<Env> | undefined,
	db: Database,
	course: Pick<Course, 'code'>,
	asked: string | null,
	now: Date
): Promise<{
	editions: ReportEdition[];
	chosen: string | null;
	report: Report | null;
	unreadable: boolean;
}> {
	const [current, filed] = await Promise.all([
		orNull(
			() => getCurrentEdition(env, db, course.code, now),
			`the current edition of ${course.code}`
		),
		reportEditions(db, course.code)
	]);

	const offered = filed.map((e) => ({ id: e.id, number: e.number }));
	if (current && !offered.some((e) => e.id === current.version.id)) {
		offered.push({ id: current.version.id, number: current.version.number });
	}
	offered.sort((a, b) => (b.number ?? 0) - (a.number ?? 0));
	const editions = offered.map((e) => ({
		id: e.id,
		label: `Edition ${e.number ?? e.id}${e.id === current?.version.id ? ' (current)' : ''}`
	}));

	const chosen =
		(asked && editions.find((e) => e.id === asked)?.id) ??
		current?.version.id ??
		editions[0]?.id ??
		null;
	const none = { editions, chosen, report: null, unreadable: false };
	if (!chosen || !filed.some((e) => e.id === chosen)) return none;

	const all = countedLessons(
		await reportLessons(db, { course: course.code, editionId: chosen }),
		chosen
	);
	if (!all.length) return none;

	const edition =
		chosen === current?.version.id
			? current
			: await orNull(() => getEdition(env, db, chosen, now), `edition ${chosen}`);
	if (!edition) return { ...none, unreadable: true };
	const shape = await outline(env, db, edition, now);
	const lessons = countedLessons(all, chosen, shape);
	return {
		...none,
		report: lessons.length
			? courseReport(lessons, shape, {
					label: course.code,
					minStudents: MOST_OFTEN_STUDENTS,
					passes: await reportPasses(db, { course: course.code, editionId: chosen })
				})
			: null
	};
}

/** A request's report, or why there is none to show. */
export type RequestReport = { report: Report | null; unreadable: boolean };

/**
 * One request's report, on its kept edition: `report` null for a student
 * without gradesheets, before a lesson counts, and while the edition can't be
 * read (`unreadable`).
 */
export async function readRequestReport(
	env: Partial<Env> | undefined,
	db: Database,
	request: Pick<Enrollment, 'id' | 'course' | 'editionId'>,
	now: Date
): Promise<RequestReport> {
	const none = { report: null, unreadable: false };
	if (!isGradesheetStudent(request)) return none;
	const editionId = request.editionId!;
	const filed = countedLessons(await reportLessons(db, { enrollmentId: request.id }), editionId);
	if (!filed.length) return none;

	const edition = await orNull(() => getEdition(env, db, editionId, now), `edition ${editionId}`);
	if (!edition) return { ...none, unreadable: true };
	const shape = await outline(env, db, edition, now);
	const lessons = countedLessons(filed, editionId, shape);
	return {
		...none,
		report: lessons.length
			? courseReport(lessons, shape, {
					label: request.course,
					minStudents: 1,
					passes: await reportPasses(db, { enrollmentId: request.id })
				})
			: null
	};
}
