import { describe, expect, it } from 'vitest';
import {
	catalogueSchema,
	courseEditionSchema,
	courseListSchema
} from '$lib/server/cms/courseware-schema';
import { CMS_TOKEN, CMS_URL, fakeCatalogue, fakeCms, fakeEdition, fakeGradePoint } from './cms';

const get = (cms: ReturnType<typeof fakeCms>, path: string, token: string | null = CMS_TOKEN) =>
	cms.fetch(`${CMS_URL}${path}`, token ? { headers: { authorization: `Bearer ${token}` } } : {});

describe('fakeCms', () => {
	it('serves documents the schema passes whole, with nothing dropped', async () => {
		const cms = fakeCms();

		const edition = await (await get(cms, '/api/courseware/courses/X-GC/current')).json();
		expect(courseEditionSchema.parse(edition)).toEqual(edition);
		const catalogue = await (await get(cms, '/api/courseware/catalogue')).json();
		expect(catalogueSchema.parse(catalogue)).toEqual(catalogue);
		const courses = await (await get(cms, '/api/courseware/courses')).json();
		expect(courseListSchema.parse(courses)).toEqual(courses);
	});

	it('serves an edition with a numbered scale, minimums and locations', () => {
		const edition = fakeEdition();
		const plans = edition.modules[0].lessonPlans;

		expect(edition.scale?.points.map((point) => point.number)).toEqual([1, 2, 3, 4]);
		expect(edition.defaultMinimum?.number).toBe(3);
		expect(plans.map((plan) => [plan.code, plan.locations, plan.minimum?.number ?? null])).toEqual([
			['X-GC-1', ['classroom'], null],
			['X-GC-2', ['live', 'sweatbox'], 2],
			['X-GC-EX', [], null]
		]);
		expect(plans.map((plan) => plan.isExam)).toEqual([false, false, true]);
	});

	it('lists each course with its current and draft versions, and one with no edition', async () => {
		const cms = fakeCms({
			editions: [
				fakeEdition(),
				fakeEdition({ version: { number: 2 } }),
				fakeEdition({ version: { number: 3, status: 'draft' } })
			],
			courses: [{ code: 'X-LC', title: 'Made-up Local' }]
		});

		const list = await (await get(cms, '/api/courseware/courses')).json();

		expect(list).toEqual({
			courses: [
				{
					id: 'course-x-gc',
					code: 'X-GC',
					title: 'Made-up course X-GC',
					authors: ['9000001'],
					currentVersion: { id: 'x-gc-v2', number: 2 },
					draftVersion: { id: 'x-gc-v3', number: 3 }
				},
				{
					id: 'course-x-lc',
					code: 'X-LC',
					title: 'Made-up Local',
					authors: [],
					currentVersion: null,
					draftVersion: null
				}
			]
		});
	});

	it('serves the newest published edition as current, and any published edition by id', async () => {
		const cms = fakeCms({ editions: [fakeEdition()] });
		cms.publish(fakeEdition({ version: { number: 2 } }));
		cms.publish(fakeEdition({ version: { number: 3, status: 'draft' } }));

		const current = await (await get(cms, '/api/courseware/courses/X-GC/current')).json();
		expect(current).toMatchObject({ version: { id: 'x-gc-v2', number: 2 } });
		const older = await (await get(cms, '/api/courseware/versions/x-gc-v1')).json();
		expect(older).toMatchObject({ version: { id: 'x-gc-v1', number: 1 } });

		expect((await get(cms, '/api/courseware/versions/x-gc-v3')).status).toBe(404);
		expect((await get(cms, '/api/courseware/versions/nope')).status).toBe(404);
		expect((await get(cms, '/api/courseware/courses/X-LC/current')).status).toBe(404);
	});

	it('refuses a read without the training token, and the draft with it', async () => {
		const cms = fakeCms();

		expect((await get(cms, '/api/courseware/courses', null)).status).toBe(401);
		expect((await get(cms, '/api/courseware/catalogue', 'another-token')).status).toBe(401);
		expect((await get(cms, '/api/courseware/courses/X-GC/draft')).status).toBe(401);
	});

	it('fails when told to, until it recovers, and records every request', async () => {
		const cms = fakeCms();

		cms.fail(503, (call) => call.read === 'edition');
		expect((await get(cms, '/api/courseware/versions/x-gc-v1')).status).toBe(503);
		expect((await get(cms, '/api/courseware/courses')).status).toBe(200);
		cms.fail('down');
		await expect(get(cms, '/api/courseware/courses')).rejects.toThrow('fetch failed');
		cms.recover();
		expect((await get(cms, '/api/courseware/versions/x-gc-v1')).status).toBe(200);

		expect(cms.calls.map(({ read, key, status }) => [read, key, status])).toEqual([
			['edition', 'x-gc-v1', 503],
			['courses', null, 200],
			['courses', null, null],
			['edition', 'x-gc-v1', 200]
		]);
		expect(cms.calls[0]).toMatchObject({
			path: '/api/courseware/versions/x-gc-v1',
			token: CMS_TOKEN
		});
	});

	it('takes overrides for the parts a test cares about', () => {
		const scale = {
			id: 'scale-x2',
			name: 'Half-numbered',
			points: [fakeGradePoint(1), fakeGradePoint(2, { number: null })]
		};
		const edition = fakeEdition({ course: { code: 'X-LC' }, scale, defaultMinimum: null });

		expect(courseEditionSchema.parse(edition)).toEqual(edition);
		expect(edition.version.id).toBe('x-lc-v1');
		expect(edition.scale?.points.map((point) => point.number)).toEqual([1, null]);
		expect(catalogueSchema.parse(fakeCatalogue({ positions: [] })).positions).toEqual([]);
	});
});
