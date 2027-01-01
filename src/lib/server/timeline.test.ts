import { describe, expect, it } from 'vitest';
import type { ActivityLogEntry } from '$lib/db/schema/activity-log';
import type { Certification } from '$lib/db/schema/certifications';
import type { TeacherQualification } from '$lib/db/schema/teachers';
import { buildTimeline, describeActivity, withRecords, type StudentHistory } from './timeline';

const t = (iso: string) => new Date(iso);

function activity(overrides: Partial<ActivityLogEntry>): ActivityLogEntry {
	return {
		id: 'a',
		cid: '1',
		event: 'roster.joined',
		detail: null,
		actor: null,
		at: t('2026-01-01T00:00:00Z'),
		...overrides
	};
}

/** A student's request as the log reads it. */
function request(
	overrides: Partial<StudentHistory['requests'][number]>
): StudentHistory['requests'][number] {
	return {
		id: 'req-1',
		cid: '1000100',
		jiraIssueKey: null,
		course: 'S-GC',
		status: 'in-training',
		createdAt: t('2026-09-01T12:00:00Z'),
		enrolledBy: null,
		vatusaAssignedOn: null,
		vatusaCompletedOn: null,
		teacherAssignedOn: null,
		reFailedOn: null,
		statusSince: null,
		withdrawnAt: null,
		...overrides
	};
}

function qualification(overrides: Partial<TeacherQualification>): TeacherQualification {
	return {
		id: 'q',
		cid: '1',
		code: 'S-GC',
		level: 'teacher',
		basis: 'manual',
		note: null,
		startedAt: t('2026-02-01T00:00:00Z'),
		startedBy: '9',
		endedAt: null,
		endedBy: null,
		endedReason: null,
		...overrides
	};
}

describe('describeActivity', () => {
	it('shows before and after for edits', () => {
		expect(describeActivity('teacher.slots', { from: null, to: 3 })).toBe('not set → 3');
		expect(describeActivity('teacher.status', { from: 'active', to: 'loa' })).toBe('Active → LOA');
	});

	it('shows only the new availability, which can be long', () => {
		expect(describeActivity('teacher.availability', { from: 'old', to: 'Weekends' })).toBe(
			'Now: Weekends'
		);
	});

	it('names the role for role changes', () => {
		expect(describeActivity('teacher.role-added', { role: 'INS' })).toBe('INS');
	});

	it('has nothing to say without detail', () => {
		expect(describeActivity('roster.joined', null)).toBeNull();
	});
});

describe('buildTimeline', () => {
	it("leaves a course's gradesheets switch off the timeline of the admin who changed it", () => {
		const entries = buildTimeline({
			activity: [
				activity({ event: 'roster.joined' }),
				activity({
					id: 'b',
					event: 'course.gradesheets',
					detail: { from: 'off', to: 'on', note: 'S-GC' },
					actor: '1'
				})
			],
			qualifications: [],
			certifications: []
		});

		expect(entries.map((entry) => entry.title)).toEqual(['Joined the ZID roster']);
	});

	it('merges every source, newest first', () => {
		const entries = buildTimeline({
			activity: [activity({ at: t('2026-01-01T00:00:00Z') })],
			qualifications: [qualification({ startedAt: t('2026-03-01T00:00:00Z') })],
			certifications: [
				{
					code: 'S-GC',
					kind: 'certification',
					grantedAt: t('2026-02-01T00:00:00Z'),
					grantedBy: null,
					grantBasis: 'auto-arrival',
					grantNote: 'S1 on arrival',
					needsReview: false,
					revokedAt: null,
					revokedBy: null,
					revokedReason: null
				} as Certification
			]
		});

		expect(entries.map((entry) => entry.kind)).toEqual([
			'qualification',
			'certification',
			'roster'
		]);
		expect(entries[1].detail).toBe('Granted on arrival · S1 on arrival');
	});

	// A level change is an end and a start at the same instant: one entry.
	it('shows a level change once', () => {
		const changedAt = t('2026-04-01T00:00:00Z');
		const entries = buildTimeline({
			activity: [],
			qualifications: [
				qualification({ id: '1', level: 'teacher', endedAt: changedAt, endedReason: 'Changed' }),
				qualification({ id: '2', level: 'evaluator', startedAt: changedAt })
			],
			certifications: []
		});

		expect(entries.map((entry) => entry.title)).toEqual([
			'Qualified: Teacher and Evaluator',
			'Qualified: Teacher'
		]);
	});

	it('shows an ending on its own as a return to No Qual, with the reason', () => {
		const entries = buildTimeline({
			activity: [],
			qualifications: [
				qualification({
					endedAt: t('2026-09-01T00:00:00Z'),
					endedReason: 'Off the teacher roster for more than 6 months'
				})
			],
			certifications: []
		});

		expect(entries[0]).toMatchObject({
			title: 'Qualification ended: back to No Qual',
			detail: 'Off the teacher roster for more than 6 months',
			tag: 'S-GC',
			actor: null
		});
	});

	it('puts each request’s failed rating exam on its day, with the course and no time or actor', () => {
		const entries = buildTimeline({
			activity: [activity({ id: 'later', at: t('2026-11-20T00:00:00Z') })],
			qualifications: [],
			certifications: [],
			student: { requests: [request({ reFailedOn: '2026-11-18' })], lessons: [] }
		});

		expect(entries.map((e) => e.title)).toEqual([
			'Joined the ZID roster',
			'Rating exam not passed',
			'Requested training'
		]);
		expect(entries[1]).toEqual({
			at: t('2026-11-18T12:00:00Z'),
			day: true,
			kind: 'request',
			title: 'Rating exam not passed',
			detail: null,
			actor: null,
			tag: 'S-GC',
			flag: null
		});
	});

	it('draws a student’s training from their requests and lessons, newest first', () => {
		const entries = buildTimeline({
			activity: [],
			qualifications: [],
			certifications: [],
			student: {
				requests: [
					request({
						status: 'completed',
						enrolledBy: 'Ada Admin',
						vatusaAssignedOn: '2026-09-02',
						vatusaCompletedOn: '2026-09-05',
						teacherAssignedOn: '2026-09-10',
						statusSince: t('2026-11-20T15:00:00Z')
					})
				],
				lessons: [
					{
						id: 'g1',
						enrollmentId: 'req-1',
						planCode: 'X-GC-1',
						planTitle: 'Finding your way around',
						teacherCid: '9',
						startedAt: t('2026-09-12T15:00:00Z'),
						result: 'not-passed',
						voidedAt: t('2026-09-13T15:00:00Z'),
						voidedByCid: '8',
						correctedAt: t('2026-09-12T18:00:00Z'),
						correctedByCid: '9'
					}
				]
			}
		});

		expect(entries.map((e) => [e.title, e.detail, e.actor, e.day ?? false])).toEqual([
			['Course completed', null, null, false],
			['Lesson voided: X-GC-1 Finding your way around', null, '8', false],
			['Lesson corrected: X-GC-1 Finding your way around', null, '9', false],
			['Lesson: X-GC-1 Finding your way around', 'Not passed', '9', false],
			['Teacher assigned', null, null, true],
			['VATUSA Academy course passed', null, null, true],
			['VATUSA Academy course assigned', null, null, true],
			['Requested training', 'Enrolled by Ada Admin', null, false]
		]);
		expect(new Set(entries.map((e) => `${e.kind} ${e.tag}`))).toEqual(new Set(['request S-GC']));
	});

	it('words a logged request event by what it changed, tags its course, and drops the drawn line it replaces', () => {
		const at = t('2026-09-10T15:00:00Z');
		const logged = (event: ActivityLogEntry['event'], detail: object, actor: string | null) =>
			activity({ id: event, event, detail: { course: 'S-GC', ...detail }, actor, at });
		const entries = buildTimeline({
			activity: [
				logged('request.status', { from: 'waitlist', to: 'in-training' }, '7'),
				logged('request.teacher', { from: null, to: 'KT' }, '7'),
				logged('request.next-lesson', { to: 'X-GC-2 Issuing clearances' }, '9'),
				logged('request.vatusa-assigned', {}, null)
			],
			qualifications: [],
			certifications: [],
			student: {
				requests: [
					request({
						status: 'in-training',
						statusSince: at,
						teacherAssignedOn: '2026-09-10',
						vatusaAssignedOn: '2026-09-10'
					})
				],
				lessons: []
			}
		});

		expect(
			entries
				.map((e) => [e.title, e.detail, e.actor, e.tag])
				.sort((a, b) => (a[0]! < b[0]! ? -1 : 1))
		).toEqual([
			['Moved to In Training', 'From On the waitlist', '7', 'S-GC'],
			['Next lesson changed', 'X-GC-2 Issuing clearances', '9', 'S-GC'],
			['Requested training', null, null, 'S-GC'],
			['Teacher assigned', 'KT', '7', 'S-GC'],
			['VATUSA Academy course assigned', null, null, 'S-GC']
		]);
	});

	it('links a lesson to its gradesheet, and a request’s lines to its page once it has a card', () => {
		const lesson = {
			id: 'g1',
			enrollmentId: 'req-1',
			planCode: 'X-GC-1',
			planTitle: 'Finding your way around',
			teacherCid: '9',
			startedAt: t('2026-09-12T15:00:00Z'),
			result: 'passed' as const,
			voidedAt: null,
			voidedByCid: null,
			correctedAt: null,
			correctedByCid: null
		};
		const links = (jiraIssueKey: string | null) =>
			buildTimeline({
				activity: [
					activity({
						id: 'p',
						event: 'request.placed',
						detail: { course: 'S-GC' },
						at: t('2026-09-11T00:00:00Z')
					}),
					// Not about a request: no link, whatever its tag.
					activity({ id: 'j', at: t('2026-08-01T00:00:00Z') })
				],
				qualifications: [],
				certifications: [],
				student: { requests: [request({ jiraIssueKey })], lessons: [lesson] }
			}).map((e) => e.href ?? null);

		const page = '/students/1000100/enrollments/TRK-7';
		expect(links('TRK-7')).toEqual(['/gradesheets/g1', page, page, null]);
		expect(links(null)).toEqual(['/gradesheets/g1', null, null, null]);
	});

	it('says where an open request stands, and when a withdrawn one was withdrawn', () => {
		const titles = (status: string, more = {}) =>
			buildTimeline({
				activity: [],
				qualifications: [],
				certifications: [],
				student: {
					requests: [
						request({ status: status as never, statusSince: t('2026-10-01T00:00:00Z'), ...more })
					],
					lessons: []
				}
			}).map((e) => [e.title, e.at.toISOString().slice(0, 10)]);

		expect(titles('waitlist')).toEqual([['Requested training', '2026-09-01']]);
		expect(titles('in-training')[0]).toEqual(['Moved to In Training', '2026-10-01']);
		expect(titles('rating-exam')[0]).toEqual(['Recommended for the rating exam', '2026-10-01']);
		expect(titles('needs-catp')[0][0]).toBe('Moved to Needs CATP');
		expect(titles('removed')[0][0]).toBe('Removed from training');
		expect(titles('withdrawn', { withdrawnAt: t('2026-10-03T00:00:00Z') })[0]).toEqual([
			'Withdrew from training',
			'2026-10-03'
		]);
	});

	it('adds VATUSA’s other sessions and exams to a student’s log, saying no exam twice', () => {
		const record = (more: object) =>
			({
				at: '2026-11-18T18:07:00Z',
				position: 'IND_GND',
				exam: null,
				instructor: 'Tess Teacher',
				location: 'Sweatbox',
				lesson: null,
				...more
			}) as never;
		const log = buildTimeline({
			activity: [],
			qualifications: [],
			certifications: [],
			student: { requests: [request({ reFailedOn: '2026-11-01' })], lessons: [] }
		});

		const entries = withRecords(log, [
			record({}),
			// A gradesheet's record: its lesson has a line already.
			record({ lesson: { id: 'g1' } }),
			record({ at: '2026-11-01T20:00:00Z', exam: 'failed' }),
			record({ at: '2026-11-25T20:00:00Z', exam: 'passed', lesson: { id: 'g2' } })
		]);

		expect(entries.map((e) => [e.title, e.detail])).toEqual([
			['Rating exam passed', 'IND_GND · Sweatbox with Tess Teacher'],
			['Training session: IND_GND', 'Sweatbox with Tess Teacher'],
			['Training session: IND_GND', 'Sweatbox with Tess Teacher'],
			['Rating exam not passed', null],
			['Requested training', null]
		]);
	});

	it('words the request events, and shows a placing’s reason only when asked', () => {
		const rows = [
			activity({
				id: 'p',
				event: 'request.placed',
				actor: '9',
				detail: { note: 'X-GC-2', reason: 'Made-up reason.' }
			}),
			activity({ id: 'c', event: 'exam.claimed', actor: '8', detail: { note: 'S-GC, card TRK-1' } })
		];
		const staff = buildTimeline({
			activity: rows,
			qualifications: [],
			certifications: [],
			reasons: true
		});
		const others = buildTimeline({ activity: rows, qualifications: [], certifications: [] });

		expect(staff.map((e) => [e.kind, e.title, e.detail])).toEqual([
			['request', 'Placed at a lesson plan', 'X-GC-2 · Made-up reason.'],
			['request', 'Exam claimed', 'S-GC, card TRK-1']
		]);
		expect(others.map((e) => e.detail)).toEqual(['X-GC-2', 'S-GC, card TRK-1']);
	});

	it('flags a certification that still needs review', () => {
		const [entry] = buildTimeline({
			activity: [],
			qualifications: [],
			certifications: [
				{
					code: 'E-RC',
					kind: 'certification',
					grantedAt: t('2026-02-01T00:00:00Z'),
					grantBasis: 'auto-arrival',
					needsReview: true,
					revokedAt: null
				} as Certification
			]
		});
		expect(entry.flag).toBe('Needs review');
	});
});
