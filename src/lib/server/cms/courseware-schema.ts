/**
 * What payload serves of its courseware, as this app reads it: the course
 * list, one edition of a course (payload's course-version document) and the
 * catalogue. A hand copy of payload's contract, the types in its
 * `src/courseware/document.ts`; keep the two in step.
 *
 * Every object drops the fields it doesn't name, so an addition in payload
 * breaks nothing here, and so does a new value of one of payload's enums (see
 * `courseEditionSchema`). A field that is missing, or of another type, refuses
 * the whole document.
 */
import { z } from 'zod';

const versionRef = z.object({ id: z.string(), number: z.number() });

const courseSummarySchema = z.object({
	id: z.string(),
	code: z.string(),
	title: z.string(),
	/** Identity CIDs of the course's authors. */
	authors: z.array(z.string()),
	/** Null until an edition of the course has been published. */
	currentVersion: versionRef.nullable(),
	/** The newest draft, if there is one. This app never reads a draft. */
	draftVersion: versionRef.nullable()
});

/** `GET /api/courseware/courses`. */
export const courseListSchema = z.object({ courses: z.array(courseSummarySchema) });

/**
 * One point of a grading scale, numbered from 1 in the scale's order (lowest
 * first). `number` is what grades are averaged by: null until a Training
 * Admin enters it, and on an edition published before numbers existed.
 */
const gradePointSchema = z.object({
	position: z.number(),
	label: z.string(),
	description: z.string(),
	number: z.number().nullable()
});

/** A task as a lesson plan points at it. `number` comes from the tree, e.g. "2.3.1". */
const taskRefSchema = z.object({ id: z.string(), number: z.string(), name: z.string() });

/** A task as one lesson plan teaches it. */
const lessonPlanTaskSchema = z.object({
	id: z.string(),
	task: taskRefSchema,
	/** Whether a student must reach the minimum on it to advance. */
	required: z.boolean(),
	statements: z.object({ knowledge: z.string(), skill: z.string() }),
	teacherNotes: z.string()
});

/** A chart, video or other link a lesson plan offers. `note` is for the teacher only. */
const lessonPlanResourceSchema = z.object({
	id: z.string(),
	title: z.string(),
	url: z.string(),
	teacherOnly: z.boolean(),
	note: z.string()
});

const DIFFICULTIES = ['easy', 'medium', 'hard'] as const;

const scenarioEventSchema = z.object({
	id: z.string(),
	/**
	 * The difficulty it first appears at; harder ones keep what easier ones have.
	 * Null for one this app doesn't know (`fallBackOnNewValues`): it appears at
	 * every difficulty.
	 */
	difficulty: z.enum(DIFFICULTIES).nullable(),
	callsign: z.string(),
	aircraftType: z.string(),
	description: z.string()
});

const scenarioSchema = z.object({
	id: z.string(),
	name: z.string(),
	airport: z.string(),
	/** The position's vNAS id: the `id` of one of the catalogue's `positions`. */
	studentPosition: z.string(),
	/** As `studentPosition`. */
	teacherPosition: z.string(),
	description: z.string(),
	events: z.array(scenarioEventSchema),
	atctrainer: z.string(),
	retired: z.boolean()
});

/** One item of a lesson outline. Items nest at most three levels deep. */
const outlineItemSchema = z.object({
	id: z.string(),
	title: z.string(),
	body: z.string(),
	/** For teachers only. */
	teacherNote: z.string(),
	/** Ids of rows in the lesson plan's `resources`, in pick order. */
	resources: z.array(z.string()),
	get items() {
		return z.array(outlineItemSchema);
	}
});

/** Where a lesson plan can be taught, in this order. */
const LOCATIONS = ['classroom', 'live', 'sweatbox'] as const;
const locationSchema = z.enum(LOCATIONS);

const lessonPlanSchema = z.object({
	id: z.string(),
	code: z.string(),
	title: z.string(),
	description: z.string(),
	/** The rich-text body as Lexical's JSON, kept whole; null when the plan has none. */
	body: z.record(z.string(), z.unknown()).nullable(),
	/** Minutes. */
	time: z.number().nullable(),
	isExam: z.boolean(),
	/** In the order classroom, live, sweatbox; `[]` names none, which means all three. */
	locations: z.array(locationSchema),
	minimum: gradePointSchema.nullable(),
	tasks: z.array(lessonPlanTaskSchema),
	/** Students see them too unless `teacherOnly`. */
	resources: z.array(lessonPlanResourceSchema),
	outline: z.array(outlineItemSchema),
	scenarios: z.array(scenarioSchema)
});

const moduleSchema = z.object({
	id: z.string(),
	title: z.string(),
	description: z.string(),
	lessonPlans: z.array(lessonPlanSchema)
});

/**
 * `GET /api/courseware/courses/:code/current` and
 * `GET /api/courseware/versions/:id`: one whole edition of a course.
 *
 * Payload's enums that nothing here branches on (position types, ratings, the
 * version's status) are read as strings, so a value payload adds doesn't
 * refuse the edition. The two that lesson setup branches on fall back instead
 * (`fallBackOnNewValues`).
 */
export const courseEditionSchema = z.preprocess(
	fallBackOnNewValues,
	z.object({
		course: z.object({
			id: z.string(),
			code: z.string(),
			title: z.string(),
			authors: z.array(z.string()),
			prerequisitesNote: z.string(),
			/** Hours counted across all the listed position types together, e.g. `TWR`. */
			consolidation: z.object({ hours: z.number(), positionTypes: z.array(z.string()) }).nullable(),
			/** A rating, e.g. `S2`. */
			ratingExam: z.string().nullable(),
			/** A rating, e.g. `S2`. */
			academyExam: z.string().nullable(),
			estimatedWeeks: z.object({ min: z.number(), max: z.number() }).nullable(),
			moodleUrl: z.string().nullable(),
			/** Every row must be met; a row is met by holding any one of its credentials. */
			prerequisites: z.array(z.object({ anyOf: z.array(z.string()) })),
			credentialIssued: z.string().nullable()
		}),
		version: z.object({
			id: z.string(),
			number: z.number(),
			/** `published` for every edition this app reads. */
			status: z.string(),
			description: z.string(),
			/** Minutes. */
			time: z.number().nullable(),
			completionStandard: z.string(),
			updatedAt: z.string()
		}),
		scale: z
			.object({ id: z.string(), name: z.string(), points: z.array(gradePointSchema) })
			.nullable(),
		defaultMinimum: gradePointSchema.nullable(),
		modules: z.array(moduleSchema)
	})
);

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

const known = <T extends string>(values: readonly T[], value: unknown): value is T =>
	(values as readonly string[]).includes(value as string);

/**
 * An edition as served, with each lesson plan location this app doesn't know
 * read as `classroom`, and each scenario event difficulty it doesn't know as
 * none, logged once for the whole document. Anything not shaped as the schema
 * expects is left for the schema to refuse.
 */
function fallBackOnNewValues(body: unknown): unknown {
	if (!isRecord(body) || !Array.isArray(body.modules)) return body;
	const unknown: string[] = [];

	const plan = (plan: unknown): unknown => {
		if (!isRecord(plan)) return plan;
		let next = plan;
		const locations = plan.locations;
		if (
			Array.isArray(locations) &&
			locations.every((value) => typeof value === 'string') &&
			!locations.every((value) => known(LOCATIONS, value))
		) {
			for (const value of locations.filter((value) => !known(LOCATIONS, value))) {
				unknown.push(`location "${value}" on ${String(plan.code)}`);
			}
			const read = new Set(
				locations.map((value) => (known(LOCATIONS, value) ? value : 'classroom'))
			);
			next = { ...next, locations: LOCATIONS.filter((value) => read.has(value)) };
		}
		if (Array.isArray(plan.scenarios)) {
			next = { ...next, scenarios: plan.scenarios.map((s) => scenario(s, plan.code)) };
		}
		return next;
	};

	const scenario = (scenario: unknown, code: unknown): unknown => {
		if (!isRecord(scenario) || !Array.isArray(scenario.events)) return scenario;
		const events = scenario.events.map((event) => {
			if (!isRecord(event)) return event;
			const { difficulty } = event;
			if (typeof difficulty !== 'string' || known(DIFFICULTIES, difficulty)) return event;
			unknown.push(`difficulty "${difficulty}" on ${String(code)}`);
			return { ...event, difficulty: null };
		});
		return { ...scenario, events };
	};

	const modules = body.modules.map((module) =>
		isRecord(module) && Array.isArray(module.lessonPlans)
			? { ...module, lessonPlans: module.lessonPlans.map(plan) }
			: module
	);
	if (unknown.length === 0) return body;

	const course = isRecord(body.course) ? body.course.code : undefined;
	const number = isRecord(body.version) ? body.version.number : undefined;
	console.warn(
		`[training-tools] ${String(course)} edition ${String(number)} has values this app doesn't know; read as classroom (a location) or none (a difficulty):`,
		unknown.join('; ')
	);
	return { ...body, modules };
}

const facilitySchema = z.object({ id: z.string(), name: z.string() });

/** One of ZID's positions, as payload copies it from vNAS. */
const cataloguePositionSchema = z.object({
	/** vNAS's id, which a scenario's positions name. */
	id: z.string(),
	callsign: z.string(),
	name: z.string(),
	shortName: z.string().nullable(),
	radioName: z.string(),
	/** In Hz. */
	frequency: z.number(),
	facility: facilitySchema.extend({ parent: facilitySchema.nullable() }),
	starred: z.boolean(),
	requiredCredentials: z.array(z.object({ anyOf: z.array(z.string()) })),
	retired: z.boolean()
});

const catalogueTaskSchema = z.object({
	id: z.string(),
	number: z.string(),
	name: z.string(),
	description: z.string(),
	knowledgeStatement: z.string(),
	skillStatement: z.string(),
	parentId: z.string().nullable(),
	retired: z.boolean(),
	/** `fromTaskId` is the task the mapping is written on: this one or an ancestor. */
	mappings: z.array(z.object({ competencyId: z.string(), fromTaskId: z.string() })),
	citations: z.array(
		z.object({
			sourceId: z.string(),
			place: z.string(),
			title: z.string().nullable(),
			url: z.string().nullable()
		})
	)
});

/** `GET /api/courseware/catalogue`. */
export const catalogueSchema = z.object({
	frameworks: z.array(z.object({ id: z.string(), name: z.string(), edition: z.string() })),
	competencies: z.array(
		z.object({
			id: z.string(),
			frameworkId: z.string(),
			sourceId: z.string(),
			title: z.string(),
			/** Empty for a heading. */
			text: z.string(),
			parentId: z.string().nullable(),
			sourceReference: z.string(),
			rubricTheory: z.string(),
			rubricPractical: z.string(),
			pairedGcapCode: z.string()
		})
	),
	sources: z.array(
		z.object({ id: z.string(), name: z.string(), edition: z.string(), url: z.string() })
	),
	/** Certifications by rank, then endorsements by code, retired ones included. */
	credentials: z.array(
		z.object({
			id: z.string(),
			code: z.string(),
			/** `certification` or `endorsement`, so far. */
			kind: z.string(),
			name: z.string(),
			description: z.string(),
			rank: z.number().nullable(),
			/** Ratings, e.g. `S1`. */
			grantedOnArrival: z.array(z.string()),
			retired: z.boolean()
		})
	),
	/** By callsign, retired ones included. */
	positions: z.array(cataloguePositionSchema),
	/** In tree order: each task follows its parent. */
	tasks: z.array(catalogueTaskSchema)
});

export type CourseList = z.infer<typeof courseListSchema>;
export type CourseSummary = z.infer<typeof courseSummarySchema>;
export type CourseEdition = z.infer<typeof courseEditionSchema>;
export type GradePoint = z.infer<typeof gradePointSchema>;
export type GradingScale = NonNullable<CourseEdition['scale']>;
export type Module = z.infer<typeof moduleSchema>;
export type LessonPlan = z.infer<typeof lessonPlanSchema>;
export type LessonLocation = z.infer<typeof locationSchema>;
export type LessonPlanTask = z.infer<typeof lessonPlanTaskSchema>;
export type LessonPlanResource = z.infer<typeof lessonPlanResourceSchema>;
export type OutlineItem = z.infer<typeof outlineItemSchema>;
export type Scenario = z.infer<typeof scenarioSchema>;
export type ScenarioEvent = z.infer<typeof scenarioEventSchema>;
export type Catalogue = z.infer<typeof catalogueSchema>;
export type CatalogueTask = z.infer<typeof catalogueTaskSchema>;
