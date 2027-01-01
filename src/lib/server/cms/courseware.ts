/**
 * Payload's courseware, as gradesheets read it: the course list, a course's
 * current edition, any published edition by id, and the catalogue. Each is
 * read through its copy in D1 (`readThroughCopy`), so a copy serves when the
 * CMS is down, whatever its age, and each is checked against
 * `./courseware-schema` before anything uses it.
 *
 * Unlike the teacher resources, unset CMS settings are an error here
 * (`CmsNotConfiguredError`), copy or no copy: a gradesheet cannot do without
 * its edition.
 */
import { z } from 'zod';
import type { Database } from '$lib/server/db';
import { d1Copies } from './copies';
import {
	catalogueSchema,
	courseEditionSchema,
	courseListSchema,
	type Catalogue,
	type CourseEdition,
	type CourseSummary
} from './courseware-schema';
import { CmsError, readCms, resolveCmsConfig } from './index';
import { readThroughCopy } from './read';

export type * from './courseware-schema';

/** Where payload serves each read; also the key of its copy in D1. */
const COURSES_PATH = '/api/courseware/courses';
const CATALOGUE_PATH = '/api/courseware/catalogue';
const currentEditionPath = (code: string) =>
	`/api/courseware/courses/${encodeURIComponent(code)}/current`;
const editionPath = (id: string) => `/api/courseware/versions/${encodeURIComponent(id)}`;

/** Thrown, before anything is read, while `CMS_URL` or `TRAINING_API_TOKEN` is unset. */
export class CmsNotConfiguredError extends CmsError {
	constructor() {
		super('The CMS is not set up: CMS_URL and TRAINING_API_TOKEN must both be set');
		this.name = 'CmsNotConfiguredError';
	}
}

/**
 * Every course the CMS has, with the id and number of its current edition
 * (`currentVersion`; null until one is published). Throws `CmsError` when the
 * CMS cannot be read and there is no copy.
 */
export async function getCourses(
	env: Partial<Env> | undefined,
	db: Database,
	now = new Date()
): Promise<CourseSummary[]> {
	const list = await read(env, db, COURSES_PATH, parseCourseList, now);
	return list.courses;
}

/**
 * The current edition of the course with this code: the newest published one.
 * Null when the CMS answers that there is none (a 404: no published edition,
 * or no such course) and no copy is kept. Throws `CmsError` when the CMS
 * cannot be read and there is no copy.
 */
export function getCurrentEdition(
	env: Partial<Env> | undefined,
	db: Database,
	code: string,
	now = new Date()
): Promise<CourseEdition | null> {
	return readEdition(env, db, currentEditionPath(code), now);
}

/**
 * A published edition by its id, current or older: the one an enrolment keeps.
 * Null when the CMS answers that there is none (a 404: a draft's id, an
 * unknown or malformed one) and no copy is kept. Throws `CmsError` when the
 * CMS cannot be read and there is no copy.
 */
export function getEdition(
	env: Partial<Env> | undefined,
	db: Database,
	id: string,
	now = new Date()
): Promise<CourseEdition | null> {
	return readEdition(env, db, editionPath(id), now);
}

/**
 * The whole catalogue: the task tree, frameworks, competencies, sources,
 * credentials and positions, retired ones included. Throws `CmsError` when the
 * CMS cannot be read and there is no copy.
 */
export function getCatalogue(
	env: Partial<Env> | undefined,
	db: Database,
	now = new Date()
): Promise<Catalogue> {
	return read(env, db, CATALOGUE_PATH, parseCatalogue, now);
}

export const parseCourseList = parser('The course list', courseListSchema);
export const parseCourseEdition = parser('The course edition', courseEditionSchema);
export const parseCatalogue = parser('The catalogue', catalogueSchema);

/** A check for `readThroughCopy`: the document with unknown fields dropped, or a `CmsError`. */
function parser<T>(what: string, schema: z.ZodType<T>) {
	return (body: unknown): T => {
		const result = schema.safeParse(body);
		if (!result.success) {
			throw new CmsError(`${what} breaks the contract:\n${z.prettifyError(result.error)}`);
		}
		return result.data;
	};
}

function read<T>(
	env: Partial<Env> | undefined,
	db: Database,
	path: string,
	parse: (body: unknown) => T,
	now: Date
): Promise<T> {
	const config = resolveCmsConfig(env);
	if (!config) return Promise.reject(new CmsNotConfiguredError());
	const cms = { read: (path: string) => readCms(config, path) };
	return readThroughCopy(cms, d1Copies(db), path, parse, now);
}

/**
 * A 404 is the CMS answering, not an outage. It still serves a kept copy
 * (published editions are never withdrawn), and is null only without one.
 */
async function readEdition(
	env: Partial<Env> | undefined,
	db: Database,
	path: string,
	now: Date
): Promise<CourseEdition | null> {
	try {
		return await read(env, db, path, parseCourseEdition, now);
	} catch (err) {
		if (err instanceof CmsError && err.status === 404) return null;
		throw err;
	}
}
