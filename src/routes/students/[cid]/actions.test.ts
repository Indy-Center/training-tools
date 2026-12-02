import { describe, expect, it } from 'vitest';
import { testDb } from '$lib/server/test-db';
import { testSession } from '$lib/testing/identity';
import { describeNamedActions } from '$lib/testing/named-actions';
import { TEACHER, seedStudent, STUDENT } from '$lib/testing/seed';
import { getHeldCredentials } from '$lib/server/certifications';
import { actions } from './+page.server';

describeNamedActions('/students/[cid]', actions, [
	'comment',
	'setCertification',
	'toggleEndorsement'
]);

type Action = keyof typeof actions;

async function post(
	db: ReturnType<typeof testDb>,
	action: Action,
	roles: string[],
	form: Record<string, string>,
	viewer = '2000001'
) {
	const request = new Request('https://training.test/students/x', {
		method: 'POST',
		body: new URLSearchParams(form)
	});
	return (actions[action] as any)({
		locals: { db, session: testSession({ cid: viewer }, roles) },
		params: { cid: STUDENT.cid },
		platform: { env: {} },
		request
	});
}

const held = async (db: ReturnType<typeof testDb>) =>
	(await getHeldCredentials(db, STUDENT.cid)).map((row) => row.code).sort();

describe('/students/[cid] actions', () => {
	it('sets a certification and grants an endorsement for certification staff', async () => {
		const db = testDb();
		await seedStudent(db);
		const staff = ['training:certifications:edit'];

		expect(await post(db, 'setCertification', staff, { certification: 'A-GC' })).toEqual({
			success: true
		});
		expect(await post(db, 'toggleEndorsement', staff, { endorsement: 'S-LC' })).toEqual({
			success: true
		});
		expect(await held(db)).toEqual(['A-GC', 'S-LC']);
	});

	it('refuses what is no certification or endorsement, and one they cannot hold', async () => {
		const db = testDb();
		await seedStudent(db);
		const admin = ['training:admin'];

		expect(await post(db, 'setCertification', admin, { certification: 'S-LC' })).toMatchObject({
			status: 400,
			data: { formError: 'S-LC is not a certification' }
		});
		expect(await post(db, 'toggleEndorsement', admin, { endorsement: 'S-GC' })).toMatchObject({
			status: 400,
			data: { formError: 'S-GC is not an endorsement' }
		});
		expect(await post(db, 'toggleEndorsement', admin, { endorsement: 'T2-CTR' })).toMatchObject({
			status: 400,
			data: { formError: 'T2-CTR can only be held with E-RC.' }
		});
		expect(await held(db)).toEqual([]);
	});

	it('sends a teacher of theirs home from both, changing nothing', async () => {
		const db = testDb();
		await seedStudent(db);

		for (const [action, form] of [
			['setCertification', { certification: 'A-GC' }],
			['toggleEndorsement', { endorsement: 'S-LC' }]
		] as const) {
			await expect(post(db, action, [], form, TEACHER.cid)).rejects.toMatchObject({
				status: 303,
				location: '/'
			});
		}
		expect(await held(db)).toEqual([]);
	});
});
