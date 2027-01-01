/**
 * The CMS's (payload's) courseware reads, faked over `fetch`. Test-only:
 * nothing in the app imports it. Every course, plan, task and id is made up;
 * the documents pass `$lib/server/cms/courseware-schema`, and the answers
 * follow payload's contract as the app meets it.
 */
import type {
	Catalogue,
	CourseEdition,
	CourseSummary,
	GradePoint,
	GradingScale,
	LessonPlan,
	LessonPlanTask,
	Module
} from '$lib/server/cms/courseware-schema';
import type { GradeMark } from '$lib/grading';
import { failWith, type Failure, type FakeService } from './fetch';

export const CMS_URL = 'https://cms.test';
export const CMS_TOKEN = 'made-up-training-token';

/** The Worker's settings for the fake. */
export const CMS_ENV = { CMS_URL, TRAINING_API_TOKEN: CMS_TOKEN };

/** A grade point; `number` is its position unless given (null for one with no number). */
export function fakeGradePoint(position: number, overrides: Partial<GradePoint> = {}): GradePoint {
	return {
		position,
		label: ['Not yet', 'Nearly', 'Steady', 'Sharp'][position - 1] ?? `Point ${position}`,
		description: `Made-up description of point ${position}.`,
		number: position,
		...overrides
	};
}

/** A grade point as a gradesheet keeps a mark: `fakeGradePoint`'s position, number and label. */
export function fakeMark(position: number): Exclude<GradeMark, 'not-observed'> {
	const { label, number } = fakeGradePoint(position);
	return { position, number, label };
}

/** A made-up plan task: graded (it has statements) and required unless told otherwise. */
export function fakePlanTask(id: string, overrides: Partial<LessonPlanTask> = {}): LessonPlanTask {
	return {
		id,
		task: { id: `cat-${id}`, number: `1.${id}`, name: `Made-up task ${id}` },
		required: true,
		statements: { knowledge: 'Knows it.', skill: 'Does it.' },
		teacherNotes: '',
		...overrides
	};
}

/** A four-point scale, numbered 1 to 4. */
export function fakeScale(overrides: Partial<GradingScale> = {}): GradingScale {
	return {
		id: 'scale-x1',
		name: 'Made-up Scale',
		points: [1, 2, 3, 4].map((position) => fakeGradePoint(position)),
		...overrides
	};
}

/**
 * A lesson plan with two tasks (the first required), two resources (the
 * second for teachers only), a two-level outline and one scenario. It names
 * no locations and no minimum of its own.
 */
export function fakeLessonPlan(code: string, overrides: Partial<LessonPlan> = {}): LessonPlan {
	const id = `plan-${code.toLowerCase()}`;
	return {
		id,
		code,
		title: `Made-up lesson ${code}`,
		description: `What ${code} covers.`,
		body: null,
		time: 60,
		isExam: false,
		locations: [],
		minimum: null,
		tasks: [
			{
				id: `${id}-t1`,
				task: { id: 'task-1-1', number: '1.1', name: 'Issue a made-up clearance' },
				required: true,
				statements: {
					knowledge: 'Knows the parts of a made-up clearance.',
					skill: 'Issues one without prompting.'
				},
				teacherNotes: 'Watch the readback.'
			},
			{
				id: `${id}-t2`,
				task: { id: 'task-1-2', number: '1.2', name: 'Amend a made-up clearance' },
				required: false,
				statements: { knowledge: '', skill: '' },
				teacherNotes: ''
			}
		],
		resources: [
			{
				id: `${id}-r1`,
				title: 'Made-up chart',
				url: 'https://charts.example.com/xxx',
				teacherOnly: false,
				note: ''
			},
			{
				id: `${id}-r2`,
				title: 'Made-up answer key',
				url: 'https://charts.example.com/xxx-answers',
				teacherOnly: true,
				note: 'Keep this one to yourself.'
			}
		],
		outline: [
			{
				id: `${id}-o1`,
				title: 'Brief',
				body: 'Talk through the airport.',
				teacherNote: 'Five minutes at most.',
				resources: [`${id}-r1`],
				items: [
					{
						id: `${id}-o1a`,
						title: 'Runways',
						body: '',
						teacherNote: '',
						resources: [],
						items: []
					}
				]
			}
		],
		scenarios: [
			{
				id: `${id}-s1`,
				name: 'A quiet morning',
				airport: 'KXXX',
				studentPosition: 'pos-xxx-gnd',
				teacherPosition: 'pos-xxx-twr',
				description: 'Light traffic, one runway.',
				events: [
					{
						id: `${id}-s1-e1`,
						difficulty: 'easy',
						callsign: 'XXX123',
						aircraftType: 'B738',
						description: 'Asks for a made-up clearance.'
					}
				],
				atctrainer: '',
				retired: false
			}
		],
		...overrides
	};
}

/** What `fakeEdition` takes: the document's parts, each merged over a made-up default. */
export type FakeEditionParts = {
	course?: Partial<CourseEdition['course']>;
	version?: Partial<CourseEdition['version']>;
	scale?: GradingScale | null;
	defaultMinimum?: GradePoint | null;
	modules?: Module[];
};

/**
 * One edition of a course, as payload serves it: X-GC's published edition 1
 * unless told otherwise, on the four-point scale with a default minimum of
 * its third point, and one module of three plans: X-GC-1 (classroom), X-GC-2
 * (live and sweatbox, with its own minimum) and the exam X-GC-EX (no
 * locations). Its version id is `<code>-v<number>` in lower case
 * (`x-gc-v1`) unless given.
 */
export function fakeEdition(parts: FakeEditionParts = {}): CourseEdition {
	const code = parts.course?.code ?? 'X-GC';
	const number = parts.version?.number ?? 1;
	const scale = parts.scale === undefined ? fakeScale() : parts.scale;
	return {
		course: {
			id: `course-${code.toLowerCase()}`,
			code,
			title: `Made-up course ${code}`,
			authors: ['9000001'],
			prerequisitesNote: '',
			consolidation: null,
			ratingExam: null,
			academyExam: null,
			estimatedWeeks: { min: 3, max: 4 },
			moodleUrl: null,
			prerequisites: [],
			credentialIssued: code,
			...parts.course
		},
		version: {
			id: `${code.toLowerCase()}-v${number}`,
			number,
			status: 'published',
			description: `Edition ${number}.`,
			time: 180,
			completionStandard: 'Pass the made-up exam.',
			updatedAt: '2026-10-01T12:00:00.000Z',
			...parts.version
		},
		scale,
		defaultMinimum:
			parts.defaultMinimum === undefined ? (scale?.points[2] ?? null) : parts.defaultMinimum,
		modules: parts.modules ?? [
			{
				id: `module-${code.toLowerCase()}-1`,
				title: 'Made-up basics',
				description: 'The first things.',
				lessonPlans: [
					fakeLessonPlan(`${code}-1`, { locations: ['classroom'] }),
					fakeLessonPlan(`${code}-2`, {
						locations: ['live', 'sweatbox'],
						minimum: scale?.points[1] ?? null
					}),
					fakeLessonPlan(`${code}-EX`, { isExam: true })
				]
			}
		]
	};
}

/** A catalogue holding what `fakeEdition`'s plans name: two tasks under one, and two positions. */
export function fakeCatalogue(overrides: Partial<Catalogue> = {}): Catalogue {
	const task = (id: string, number: string, name: string, parentId: string | null) => ({
		id,
		number,
		name,
		description: '',
		knowledgeStatement: '',
		skillStatement: '',
		parentId,
		retired: false,
		mappings: parentId ? [{ competencyId: 'competency-1', fromTaskId: 'task-1' }] : [],
		citations: parentId
			? []
			: [{ sourceId: 'source-1', place: 'Chapter 1', title: null, url: null }]
	});
	const position = (id: string, callsign: string, name: string) => ({
		id,
		callsign,
		name,
		shortName: null,
		radioName: 'Made-up Radio',
		frequency: 121_900_000,
		facility: { id: 'XXX', name: 'Made-up Tower', parent: null },
		starred: false,
		requiredCredentials: [{ anyOf: ['X-GC'] }],
		retired: false
	});
	return {
		frameworks: [{ id: 'framework-1', name: 'Made-up Framework', edition: '1' }],
		competencies: [
			{
				id: 'competency-1',
				frameworkId: 'framework-1',
				sourceId: 'source-1',
				title: 'Clearances',
				text: 'Issues made-up clearances.',
				parentId: null,
				sourceReference: '1.1',
				rubricTheory: '',
				rubricPractical: '',
				pairedGcapCode: ''
			}
		],
		sources: [
			{
				id: 'source-1',
				name: 'Made-up Manual',
				edition: 'A',
				url: 'https://docs.example.com/manual'
			}
		],
		credentials: [
			{
				id: 'credential-x-gc',
				code: 'X-GC',
				kind: 'certification',
				name: 'Made-up Ground',
				description: '',
				rank: 1,
				grantedOnArrival: [],
				retired: false
			}
		],
		positions: [
			position('pos-xxx-gnd', 'XXX_GND', 'Made-up Ground'),
			position('pos-xxx-twr', 'XXX_TWR', 'Made-up Tower')
		],
		tasks: [
			task('task-1', '1', 'Made-up clearances', null),
			task('task-1-1', '1.1', 'Issue a made-up clearance', 'task-1'),
			task('task-1-2', '1.2', 'Amend a made-up clearance', 'task-1')
		],
		...overrides
	};
}

/** Which of payload's reads a request was for. */
export type CmsRead = 'courses' | 'current' | 'draft' | 'edition' | 'catalogue' | 'other';

/** One request the fake was sent. */
export type CmsCall = {
	read: CmsRead;
	/** The path asked for, e.g. `/api/courseware/versions/x-gc-v1`. */
	path: string;
	/** The course code of a `current` read, or the id of an `edition` read. */
	key: string | null;
	/** The bearer token sent, if any. */
	token: string | null;
	status: number | null;
};

/**
 * Payload's courseware reads for `editions`, as the app calls them, each
 * wanting `CMS_TOKEN` as a bearer (401 without):
 *
 * - `/api/courseware/courses`: every course an edition names, plus `courses`
 *   (for one with no edition at all), with its current and draft versions;
 * - `/api/courseware/courses/:code/current`: its published edition with the
 *   highest number, or a 404;
 * - `/api/courseware/versions/:id`: any published edition; a draft's id and an
 *   unknown one are a 404;
 * - `/api/courseware/catalogue`: `catalogue`;
 * - `/api/courseware/courses/:code/draft`: a 401, as for training-tools' key.
 *
 * With no arguments it holds `fakeEdition()` and `fakeCatalogue()`. `publish`
 * adds an edition later. `fail(failure, when?)` makes every read (or those
 * `when` picks) fail from then on, and `recover()` ends that; `calls` holds
 * every request, failed ones included.
 */
export function fakeCms(
	options: {
		editions?: CourseEdition[];
		/** Courses beyond those the editions name. */
		courses?: Pick<CourseSummary, 'code' | 'title'>[];
		catalogue?: Catalogue;
	} = {}
) {
	const editions = [...(options.editions ?? [fakeEdition()])];
	const catalogue = options.catalogue ?? fakeCatalogue();
	const calls: CmsCall[] = [];
	let failures: { when: (call: CmsCall) => boolean; failure: Failure }[] = [];

	const newest = (code: string, status: 'draft' | 'published') =>
		editions
			.filter((edition) => edition.course.code === code && edition.version.status === status)
			.sort((a, b) => b.version.number - a.version.number)[0];
	const ref = (edition: CourseEdition | undefined) =>
		edition ? { id: edition.version.id, number: edition.version.number } : null;

	function courseList(): { courses: CourseSummary[] } {
		const courses = new Map<string, CourseSummary>();
		for (const { course } of editions) {
			courses.set(course.code, {
				id: course.id,
				code: course.code,
				title: course.title,
				authors: course.authors,
				currentVersion: ref(newest(course.code, 'published')),
				draftVersion: ref(newest(course.code, 'draft'))
			});
		}
		for (const { code, title } of options.courses ?? []) {
			if (courses.has(code)) continue;
			courses.set(code, {
				id: `course-${code.toLowerCase()}`,
				code,
				title,
				authors: [],
				currentVersion: null,
				draftVersion: null
			});
		}
		return { courses: [...courses.values()] };
	}

	function route(path: string): { read: CmsRead; key: string | null } {
		if (path === '/api/courseware/courses') return { read: 'courses', key: null };
		if (path === '/api/courseware/catalogue') return { read: 'catalogue', key: null };
		const ofCourse = path.match(/^\/api\/courseware\/courses\/([^/]+)\/(current|draft)$/);
		if (ofCourse) {
			return { read: ofCourse[2] as 'current' | 'draft', key: decodeURIComponent(ofCourse[1]) };
		}
		const byId = path.match(/^\/api\/courseware\/versions\/([^/]+)$/);
		if (byId) return { read: 'edition', key: decodeURIComponent(byId[1]) };
		return { read: 'other', key: null };
	}

	function answer(call: CmsCall): Response {
		const notFound = () => Response.json({ error: 'Not found' }, { status: 404 });
		if (call.token !== CMS_TOKEN || call.read === 'draft') {
			return Response.json({ error: 'Unauthorized' }, { status: 401 });
		}
		switch (call.read) {
			case 'courses':
				return Response.json(courseList());
			case 'catalogue':
				return Response.json(catalogue);
			case 'current': {
				const edition = newest(call.key!, 'published');
				return edition ? Response.json(edition) : notFound();
			}
			case 'edition': {
				const edition = editions.find(
					({ version }) => version.id === call.key && version.status === 'published'
				);
				return edition ? Response.json(edition) : notFound();
			}
			default:
				return notFound();
		}
	}

	const fetch: FakeService['fetch'] = async (input, init) => {
		const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
		const authorization = new Headers(init?.headers).get('authorization');
		const call: CmsCall = {
			...route(url.pathname),
			path: url.pathname,
			token: authorization?.startsWith('Bearer ') ? authorization.slice(7) : null,
			status: null
		};
		calls.push(call);

		const failing = failures.find(({ when }) => when(call));
		if (failing) {
			if (typeof failing.failure === 'number') call.status = failing.failure;
			return failWith(failing.failure, { error: 'Made-up failure' }, init);
		}
		const response = answer(call);
		call.status = response.status;
		return response;
	};

	return {
		origin: CMS_URL,
		fetch,
		calls,
		/** Every edition held, drafts included. */
		editions,
		/** Add an edition; a published one with the highest number becomes its course's current. */
		publish(edition: CourseEdition) {
			editions.push(edition);
		},
		/** From now on, fail every read, or those `when` picks: a status, `'down'` or `'hang'`. */
		fail(failure: Failure = 'down', when: (call: CmsCall) => boolean = () => true) {
			failures.push({ when, failure });
		},
		/** Answer every read again. */
		recover() {
			failures = [];
		}
	};
}
