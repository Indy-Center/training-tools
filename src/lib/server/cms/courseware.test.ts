import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database } from '$lib/server/db';
import { testDb } from '$lib/server/test-db';
import {
	CMS_ENV,
	fakeCatalogue,
	fakeCms,
	fakeEdition,
	fakeGradePoint,
	fakeLessonPlan,
	fakeScale
} from '$lib/testing/cms';
import { routeFetch } from '$lib/testing/fetch';
import {
	CmsNotConfiguredError,
	getCatalogue,
	getCourses,
	getCurrentEdition,
	getEdition,
	parseCatalogue,
	parseCourseEdition,
	parseCourseList
} from './courseware';
import { CmsError } from './index';
import { getCataloguePositions } from './positions';

const ENV = CMS_ENV as Partial<Env>;
const NOW = new Date('2026-11-02T15:00:00Z');
const later = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);

describe('the courseware schema', () => {
	it('keeps the number of each grade point, null or not: the scale, the default minimum and a plan’s', () => {
		const scale = fakeScale({
			points: [fakeGradePoint(1, { number: 0 }), fakeGradePoint(2, { number: null })]
		});
		const edition = parseCourseEdition(
			fakeEdition({
				scale,
				defaultMinimum: fakeGradePoint(2, { number: null }),
				modules: [
					{
						id: 'module-1',
						title: 'One',
						description: '',
						lessonPlans: [
							fakeLessonPlan('X-GC-1', { minimum: fakeGradePoint(1, { number: 0 }) }),
							fakeLessonPlan('X-GC-2')
						]
					}
				]
			})
		);

		expect(edition.scale?.points.map((point) => point.number)).toEqual([0, null]);
		expect(edition.defaultMinimum?.number).toBeNull();
		expect(edition.modules[0].lessonPlans.map((plan) => plan.minimum?.number)).toEqual([
			0,
			undefined
		]);
	});

	it('keeps each lesson plan’s locations, and none as none', () => {
		const edition = parseCourseEdition(fakeEdition());

		expect(edition.modules[0].lessonPlans.map((plan) => plan.locations)).toEqual([
			['classroom'],
			['live', 'sweatbox'],
			[]
		]);
	});

	it('loads an edition with values payload added since: strings kept, an unknown location or difficulty falling back, logged once', () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const served = fakeEdition();
		const [first, second, third] = served.modules[0].lessonPlans;
		const scenario = first.scenarios[0];
		const withNew = {
			...served,
			course: {
				...served.course,
				consolidation: { hours: 10, positionTypes: ['TWR', 'RMP'] },
				ratingExam: 'S9',
				academyExam: 'S9'
			},
			version: { ...served.version, status: 'archived' },
			modules: [
				{
					...served.modules[0],
					lessonPlans: [
						{
							...first,
							locations: ['holodeck', 'live'],
							scenarios: [
								{
									...scenario,
									events: [
										{ ...scenario.events[0], difficulty: 'brutal' },
										...scenario.events.slice(1)
									]
								}
							]
						},
						{ ...second, locations: ['moon'] },
						third
					]
				}
			]
		};

		const edition = parseCourseEdition(withNew);

		expect(edition.course.consolidation?.positionTypes).toEqual(['TWR', 'RMP']);
		expect(edition.course.ratingExam).toBe('S9');
		expect(edition.course.academyExam).toBe('S9');
		expect(edition.version.status).toBe('archived');
		const plans = edition.modules[0].lessonPlans;
		expect(plans.map((plan) => plan.locations)).toEqual([['classroom', 'live'], ['classroom'], []]);
		expect(plans[0].scenarios[0].events[0].difficulty).toBeNull();
		expect(plans[0].scenarios[0].events.slice(1)).toEqual(scenario.events.slice(1));

		expect(warn).toHaveBeenCalledTimes(1);
		expect(warn.mock.calls[0]).toEqual([
			"[training-tools] X-GC edition 1 has values this app doesn't know; read as classroom (a location) or none (a difficulty):",
			'location "holodeck" on X-GC-1; difficulty "brutal" on X-GC-1; location "moon" on X-GC-2'
		]);

		warn.mockClear();
		parseCourseEdition(served);
		expect(warn).not.toHaveBeenCalled();
	});

	it('reads the catalogue’s new credential kinds and ratings as strings', () => {
		const catalogue = fakeCatalogue();
		const credential = {
			...catalogue.credentials[0],
			kind: 'badge',
			grantedOnArrival: ['S9']
		};
		const parsed = parseCatalogue({ ...catalogue, credentials: [credential] });
		expect(parsed.credentials[0]).toMatchObject({ kind: 'badge', grantedOnArrival: ['S9'] });
	});

	it('drops fields it does not know, at every depth, rather than refusing them', () => {
		const served = fakeEdition();
		const plan = served.modules[0].lessonPlans[0];
		const withMore = {
			...served,
			somethingNew: true,
			course: { ...served.course, somethingNew: 1 },
			scale: {
				...served.scale,
				points: served.scale!.points.map((point) => ({ ...point, colour: 'green' }))
			},
			modules: [
				{
					...served.modules[0],
					lessonPlans: [
						{
							...plan,
							bodyHtml: '<p>Made up</p>',
							outline: plan.outline.map((item) => ({
								...item,
								items: item.items.map((inner) => ({ ...inner, somethingNew: 'x' }))
							}))
						},
						...served.modules[0].lessonPlans.slice(1)
					]
				}
			]
		};

		expect(parseCourseEdition(withMore)).toEqual(served);

		const catalogue = fakeCatalogue();
		expect(parseCatalogue({ ...catalogue, somethingNew: [] })).toEqual(catalogue);
		expect(
			parseCourseList({
				courses: [
					{
						id: 'c1',
						code: 'X-GC',
						title: 'Made up',
						authors: [],
						currentVersion: { id: 'x-gc-v1', number: 1, publishedAt: 'x' },
						draftVersion: null,
						somethingNew: 1
					}
				]
			})
		).toEqual({
			courses: [
				{
					id: 'c1',
					code: 'X-GC',
					title: 'Made up',
					authors: [],
					currentVersion: { id: 'x-gc-v1', number: 1 },
					draftVersion: null
				}
			]
		});
	});

	it('keeps a lesson plan’s rich-text body whole', () => {
		const body = { root: { type: 'root', children: [{ type: 'paragraph', children: [] }] } };
		const edition = parseCourseEdition(
			fakeEdition({
				modules: [
					{
						id: 'module-1',
						title: 'One',
						description: '',
						lessonPlans: [fakeLessonPlan('X-GC-1', { body })]
					}
				]
			})
		);

		expect(edition.modules[0].lessonPlans[0].body).toEqual(body);
	});

	it('refuses a document that breaks the contract, saying where', () => {
		const served = fakeEdition();
		const noNumber = {
			...served,
			scale: {
				...served.scale,
				points: [{ position: 1, label: 'Not yet', description: '' }]
			}
		};
		const noLocations = {
			...served,
			modules: [
				{
					...served.modules[0],
					lessonPlans: [{ ...served.modules[0].lessonPlans[0], locations: undefined }]
				}
			]
		};
		const numberLocation = {
			...served,
			modules: [
				{
					...served.modules[0],
					lessonPlans: [{ ...served.modules[0].lessonPlans[0], locations: [3] }]
				}
			]
		};

		expect(() => parseCourseEdition(noNumber)).toThrow(CmsError);
		expect(() => parseCourseEdition(noNumber)).toThrow(
			/The course edition breaks the contract:[\s\S]*scale\.points\[0\]\.number/
		);
		expect(() => parseCourseEdition(noLocations)).toThrow(
			/modules\[0\]\.lessonPlans\[0\]\.locations/
		);
		expect(() => parseCourseEdition(numberLocation)).toThrow(CmsError);
		expect(() => parseCourseEdition(null)).toThrow(CmsError);
		expect(() => parseCourseList({ courses: [{ code: 'X-GC' }] })).toThrow(
			/The course list breaks the contract/
		);
		expect(() => parseCatalogue({ tasks: [] })).toThrow(/The catalogue breaks the contract/);
	});
});

describe('reading courseware', () => {
	let db: Database;
	let cms: ReturnType<typeof fakeCms>;

	beforeEach(() => {
		db = testDb();
		cms = fakeCms({
			editions: [fakeEdition(), fakeEdition({ version: { number: 2 } })],
			courses: [{ code: 'X-LC', title: 'Made-up Local' }]
		});
		vi.stubGlobal('fetch', routeFetch(cms));
		// A read that falls back to its copy is logged; these tests cause them on purpose.
		vi.spyOn(console, 'error').mockImplementation(() => {});
	});
	afterEach(() => {
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	it('reads the course list with the training token', async () => {
		const courses = await getCourses(ENV, db, NOW);

		expect(courses.map((course) => [course.code, course.currentVersion])).toEqual([
			['X-GC', { id: 'x-gc-v2', number: 2 }],
			['X-LC', null]
		]);
		expect(cms.calls).toEqual([
			{
				read: 'courses',
				path: '/api/courseware/courses',
				key: null,
				token: CMS_ENV.TRAINING_API_TOKEN,
				status: 200
			}
		]);
	});

	it('reads a course’s current edition', async () => {
		const edition = await getCurrentEdition(ENV, db, 'X-GC', NOW);

		expect(edition?.version).toMatchObject({ id: 'x-gc-v2', number: 2, status: 'published' });
		expect(edition?.scale?.points.map((point) => point.number)).toEqual([1, 2, 3, 4]);
		expect(cms.calls.map((call) => call.path)).toEqual(['/api/courseware/courses/X-GC/current']);
	});

	it('reads any published edition by its id, at versions/:id', async () => {
		const older = await getEdition(ENV, db, 'x-gc-v1', NOW);

		expect(older).toEqual(fakeEdition());
		expect(cms.calls.map((call) => call.path)).toEqual(['/api/courseware/versions/x-gc-v1']);
	});

	it('reads the whole catalogue', async () => {
		expect(await getCatalogue(ENV, db, NOW)).toEqual(fakeCatalogue());
		expect(cms.calls.map((call) => call.path)).toEqual(['/api/courseware/catalogue']);
	});

	it('is null where the CMS answers that there is no such edition', async () => {
		cms.publish(fakeEdition({ version: { number: 3, status: 'draft' } }));

		expect(await getCurrentEdition(ENV, db, 'X-LC', NOW)).toBeNull();
		expect(await getEdition(ENV, db, 'x-gc-v3', NOW)).toBeNull();
		expect(await getEdition(ENV, db, 'nope', NOW)).toBeNull();
	});

	it('uses a copy under five minutes old without asking the CMS, and asks again after', async () => {
		await getCurrentEdition(ENV, db, 'X-GC', NOW);
		cms.publish(fakeEdition({ version: { number: 3 } }));

		expect((await getCurrentEdition(ENV, db, 'X-GC', later(4)))?.version.number).toBe(2);
		expect(cms.calls).toHaveLength(1);
		expect((await getCurrentEdition(ENV, db, 'X-GC', later(6)))?.version.number).toBe(3);
		expect(cms.calls).toHaveLength(2);
	});

	it('serves each read’s copy, whatever its age, when the CMS is down', async () => {
		const courses = await getCourses(ENV, db, NOW);
		const current = await getCurrentEdition(ENV, db, 'X-GC', NOW);
		const older = await getEdition(ENV, db, 'x-gc-v1', NOW);
		const catalogue = await getCatalogue(ENV, db, NOW);
		const aYearOn = later(60 * 24 * 365);

		for (const failure of ['down', 503, 404] as const) {
			cms.recover();
			cms.fail(failure);
			expect(await getCourses(ENV, db, aYearOn)).toEqual(courses);
			expect(await getCurrentEdition(ENV, db, 'X-GC', aYearOn)).toEqual(current);
			expect(await getEdition(ENV, db, 'x-gc-v1', aYearOn)).toEqual(older);
			expect(await getCatalogue(ENV, db, aYearOn)).toEqual(catalogue);
		}
	});

	it('serves the copy when the CMS answers with a document that breaks the contract', async () => {
		const older = await getEdition(ENV, db, 'x-gc-v1', NOW);
		vi.stubGlobal('fetch', async () => Response.json({ course: 'not what was promised' }));

		expect(await getEdition(ENV, db, 'x-gc-v1', later(10))).toEqual(older);
	});

	it('throws when the CMS is down and there is no copy', async () => {
		await getEdition(ENV, db, 'x-gc-v1', NOW);
		cms.fail('down');

		await expect(getCourses(ENV, db, NOW)).rejects.toThrow(CmsError);
		await expect(getCurrentEdition(ENV, db, 'X-GC', NOW)).rejects.toThrow(CmsError);
		await expect(getEdition(ENV, db, 'x-gc-v2', NOW)).rejects.toThrow(CmsError);
		await expect(getCatalogue(ENV, db, NOW)).rejects.toThrow(CmsError);
		cms.recover();
		cms.fail(503);
		await expect(getEdition(ENV, db, 'x-gc-v2', NOW)).rejects.toThrow(/503/);
	});

	it('throws when the CMS refuses the token and there is no copy', async () => {
		const env = { ...CMS_ENV, TRAINING_API_TOKEN: 'another-token' } as Partial<Env>;

		await expect(getCourses(env, db, NOW)).rejects.toThrow(/401/);
	});

	it('is an error, copy or no copy and without asking, while the CMS settings are unset', async () => {
		await getCourses(ENV, db, NOW);
		await getEdition(ENV, db, 'x-gc-v1', NOW);
		const asked = cms.calls.length;

		for (const env of [{}, undefined, { CMS_URL: CMS_ENV.CMS_URL }, { ...CMS_ENV, CMS_URL: ' ' }]) {
			const unset = env as Partial<Env> | undefined;
			await expect(getCourses(unset, db, NOW)).rejects.toThrow(CmsNotConfiguredError);
			await expect(getCurrentEdition(unset, db, 'X-GC', NOW)).rejects.toThrow(
				CmsNotConfiguredError
			);
			await expect(getEdition(unset, db, 'x-gc-v1', NOW)).rejects.toThrow(CmsNotConfiguredError);
			await expect(getCatalogue(unset, db, NOW)).rejects.toThrow(
				'The CMS is not set up: CMS_URL and TRAINING_API_TOKEN must both be set'
			);
		}
		await expect(getCourses({}, db, NOW)).rejects.toThrow(CmsError);
		expect(cms.calls).toHaveLength(asked);
	});

	it('shares the catalogue’s copy with the training report’s positions', async () => {
		await getCatalogue(ENV, db, NOW);
		cms.fail('down');

		const positions = await getCataloguePositions(ENV, db);

		expect(positions.map((position) => position.callsign)).toEqual(['XXX_GND', 'XXX_TWR']);
	});
});
