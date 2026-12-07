import { describe, expect, it } from 'vitest';
import { fakeCatalogue, fakeEdition, fakeLessonPlan } from '$lib/testing/cms';
import type { GradeMark, Reason } from '$lib/grading';
import {
	courseReport as reportOf,
	countedLessons,
	outlineOf,
	type AverageRow,
	type ReportLesson,
	type ReportLine
} from './course-report';

const EDITION = 'x-gc-v1';

/** The report, with no kept passes unless told. */
function courseReport(
	lessons: Parameters<typeof reportOf>[0],
	outline: Parameters<typeof reportOf>[1],
	options: Omit<Parameters<typeof reportOf>[2], 'passes'> &
		Partial<Pick<Parameters<typeof reportOf>[2], 'passes'>>
) {
	return reportOf(lessons, outline, { passes: {}, ...options });
}

/** A grade at this place on a four-point scale numbered as its place. */
const grade = (position: number): GradeMark => ({
	position,
	number: position,
	label: `P${position}`
});

/** A line of X-GC-1's first task (required) or second (optional). */
function line(
	task: 't1' | 't2',
	mark: GradeMark,
	{ reason = null, name }: { reason?: Reason | null; name?: string } = {}
): ReportLine {
	return task === 't1'
		? {
				taskId: 'plan-x-gc-1-t1',
				number: '1.1',
				name: name ?? 'Issue a made-up clearance',
				required: true,
				mark,
				reason
			}
		: {
				taskId: 'plan-x-gc-1-t2',
				number: '1.2',
				name: name ?? 'Amend a made-up clearance',
				required: false,
				mark,
				reason
			};
}

let made = 0;
/** A lesson on X-GC-1 (unless told), minimum the third point, an hour long. */
function lesson(
	student: string,
	day: number,
	lines: ReportLine[],
	overrides: Partial<ReportLesson> = {}
): ReportLesson {
	made += 1;
	return {
		id: `lesson-${made}`,
		student,
		planId: 'plan-x-gc-1',
		planCode: 'X-GC-1',
		planTitle: 'Made-up lesson X-GC-1',
		editionId: EDITION,
		startedAt: new Date(`2026-11-${String(day).padStart(2, '0')}T15:00:00Z`),
		durationMinutes: 60,
		minimumPosition: 3,
		voided: false,
		test: false,
		lines,
		...overrides
	};
}

/** A passing lesson on X-GC-2, whose only task here is its first. */
function lessonTwo(student: string, day: number, minutes = 60, mark = grade(3)): ReportLesson {
	return lesson(
		student,
		day,
		[
			{
				taskId: 'plan-x-gc-2-t1',
				number: '1.1',
				name: 'Issue a made-up clearance',
				required: true,
				mark,
				reason: null
			}
		],
		{
			planId: 'plan-x-gc-2',
			planCode: 'X-GC-2',
			planTitle: 'Made-up lesson X-GC-2',
			durationMinutes: minutes
		}
	);
}

const outline = outlineOf(fakeEdition(), fakeCatalogue());

/** A row of the averages by its label, anywhere in the tree. */
function row(root: AverageRow, label: string): AverageRow | undefined {
	if (root.label === label) return root;
	for (const child of root.children) {
		const found = row(child, label);
		if (found) return found;
	}
	return undefined;
}

describe('countedLessons', () => {
	it('keeps the edition’s lessons, leaving out voided ones and tests', () => {
		const kept = lesson('a', 1, [line('t1', grade(3))]);
		const lessons = [
			kept,
			lesson('a', 2, [line('t1', grade(1))], { voided: true }),
			lesson('a', 3, [line('t1', grade(1))], { test: true }),
			lesson('a', 4, [line('t1', grade(1))], { editionId: 'x-gc-v2' })
		];

		expect(countedLessons(lessons, EDITION)).toEqual([kept]);
	});

	it('leaves out lessons on an exam plan', () => {
		const exam = lesson('a', 1, [line('t1', grade(3))], {
			planId: 'plan-x-gc-ex',
			planCode: 'X-GC-EX'
		});

		expect(countedLessons([exam], EDITION, outline)).toEqual([]);
	});
});

describe('averages', () => {
	it('puts each student’s first and latest grade on a task beside each other, once', () => {
		const report = courseReport(
			[
				// A: below at first (2), then 4 on a repeat.
				lesson('a', 1, [line('t1', grade(2), { reason: 'skill' })]),
				lesson('a', 5, [line('t1', grade(4))]),
				// B: not observed first, which is no grade; then 3.
				lesson('b', 2, [line('t1', 'not-observed')]),
				lesson('b', 6, [line('t1', grade(3))])
			],
			outline,
			{ label: 'X-GC', minStudents: 5 }
		);

		const task = row(report.averages, '1.1 Issue a made-up clearance')!;
		expect(task.summary).toEqual({ first: 2.5, latest: 3.5, grades: 2, below: 1 });
		expect(report.averages.summary).toEqual({ first: 2.5, latest: 3.5, grades: 2, below: 1 });
	});

	it('counts a repeat’s hidden line in no average, grade or reason', () => {
		const first = [
			lesson('a', 1, [line('t1', grade(3)), line('t2', grade(2), { reason: 'skill' })])
		];
		const hidden: ReportLine = { ...line('t1', grade(3)), mark: null, reason: null };
		const repeat = lesson('a', 5, [hidden, line('t2', grade(4))]);
		const options = { label: 'X-GC', minStudents: 5 };

		const without = courseReport([...first, lesson('a', 5, [line('t2', grade(4))])], outline, {
			...options
		});
		const report = courseReport([...first, repeat], outline, options);
		expect(report.averages).toEqual(without.averages);
		expect(report.reasons).toEqual(without.reasons);
		expect(row(report.averages, '1.1 Issue a made-up clearance')!.summary).toEqual({
			first: 3,
			latest: 3,
			grades: 1,
			below: 0
		});
	});

	it('orders attempts by the lesson’s start, not by when it was filed', () => {
		const report = courseReport(
			[lesson('a', 9, [line('t1', grade(4))]), lesson('a', 1, [line('t1', grade(1))])],
			outline,
			{ label: 'X-GC', minStudents: 5 }
		);

		expect(report.averages.summary).toEqual({ first: 1, latest: 4, grades: 1, below: 1 });
	});

	it('groups course, module, lesson plan, task group and task, in the edition’s order', () => {
		const report = courseReport(
			[
				lessonTwo('a', 3),
				lesson('a', 1, [line('t1', grade(3)), line('t2', grade(4))]),
				lesson('b', 1, [line('t1', grade(1), { reason: 'knowledge' })])
			],
			outline,
			{ label: 'X-GC', minStudents: 5 }
		);

		const shape = (r: AverageRow): unknown => [r.label, r.depth, r.children.map(shape)];
		expect(shape(report.averages)).toEqual([
			'X-GC',
			0,
			[
				[
					'Made-up basics',
					1,
					[
						[
							'X-GC-1 Made-up lesson X-GC-1',
							2,
							[
								[
									'1 Made-up clearances',
									3,
									[
										['1.1 Issue a made-up clearance', 4, []],
										['1.2 Amend a made-up clearance', 4, []]
									]
								]
							]
						],
						[
							'X-GC-2 Made-up lesson X-GC-2',
							2,
							[['1 Made-up clearances', 3, [['1.1 Issue a made-up clearance', 4, []]]]]
						]
					]
				]
			]
		]);
		expect(row(report.averages, 'X-GC-1 Made-up lesson X-GC-1')!.summary).toEqual({
			first: 8 / 3,
			latest: 8 / 3,
			grades: 3,
			below: 1
		});
	});

	it('shows a renamed task once, by its latest name', () => {
		const report = courseReport(
			[
				lesson('a', 1, [line('t1', grade(3))]),
				lesson('b', 4, [line('t1', grade(4), { name: 'Issue a renamed clearance' })]),
				lesson('c', 2, [line('t1', grade(2), { reason: 'skill' })])
			],
			outline,
			{ label: 'X-GC', minStudents: 5 }
		);

		const group = row(report.averages, '1 Made-up clearances')!;
		expect(group.children.map((r) => [r.label, r.summary.grades])).toEqual([
			['1.1 Issue a renamed clearance', 3]
		]);
	});

	it('names a task group by its number alone without the catalogue', () => {
		const report = courseReport(
			[lesson('a', 1, [line('t1', grade(3))])],
			outlineOf(fakeEdition(), null),
			{ label: 'X-GC', minStudents: 5 }
		);

		expect(row(report.averages, '1')?.depth).toBe(3);
	});

	it('has no rows but the course with no lessons', () => {
		const report = courseReport([], outline, { label: 'X-GC', minStudents: 5 });

		expect(report.averages).toMatchObject({
			children: [],
			summary: { first: null, latest: null, grades: 0, below: 0 }
		});
		expect(report.lessons).toBe(0);
	});
});

describe('reasons', () => {
	it('counts every grade below the minimum, first attempts and later, by course and lesson plan', () => {
		const report = courseReport(
			[
				lesson('a', 1, [line('t1', grade(2), { reason: 'skill' })]),
				lesson('a', 2, [line('t1', grade(1), { reason: 'skill' })]),
				lesson('b', 1, [line('t1', grade(2), { reason: 'knowledge' })]),
				lessonTwo('b', 4, 60, grade(1))
			],
			outline,
			{ label: 'X-GC', minStudents: 5 }
		);

		expect(report.reasons).toEqual([
			{
				label: 'X-GC',
				counts: { knowledge: 1, skill: 2, 'situational-awareness': 0, 'decision-making': 0 },
				all: 3
			},
			{
				label: 'X-GC-1 Made-up lesson X-GC-1',
				counts: { knowledge: 1, skill: 2, 'situational-awareness': 0, 'decision-making': 0 },
				all: 3
			},
			{
				label: 'X-GC-2 Made-up lesson X-GC-2',
				counts: { knowledge: 0, skill: 0, 'situational-awareness': 0, 'decision-making': 0 },
				all: 0
			}
		]);
	});
});

describe('most often below', () => {
	const five = ['a', 'b', 'c', 'd', 'e'];

	it('lists tasks with enough students, by the share below at first, with the usual reason', () => {
		const report = courseReport(
			[
				...five.map((s, i) =>
					lesson(s, 1, [
						line('t1', grade(i < 2 ? 2 : 3), { reason: i < 2 ? 'decision-making' : null }),
						line('t2', grade(i < 1 ? 1 : 4), { reason: i < 1 ? 'skill' : null })
					])
				),
				// Only four students on X-GC-2, all below: too few to list.
				...five.slice(0, 4).map((s) => lessonTwo(s, 3, 60, grade(1)))
			],
			outline,
			{ label: 'X-GC', minStudents: 5 }
		);

		expect(report.mostOftenBelow).toEqual([
			{
				task: 'X-GC-1 1.1 Issue a made-up clearance',
				below: 2,
				students: 5,
				reason: 'decision-making'
			},
			{ task: 'X-GC-1 1.2 Amend a made-up clearance', below: 1, students: 5, reason: 'skill' }
		]);
	});
});

describe('times', () => {
	it('gives each plan its planned time, the average first lesson and total with repeats', () => {
		const report = courseReport(
			[
				lesson('a', 1, [line('t1', grade(2), { reason: 'skill' })], { durationMinutes: 50 }),
				lesson('a', 2, [line('t1', grade(3))], { durationMinutes: 40 }),
				lesson('b', 1, [line('t1', grade(3))], { durationMinutes: 70 })
			],
			outline,
			{ label: 'X-GC', minStudents: 5 }
		);

		const plan = report.times.find((r) => r.label === 'X-GC-1 Made-up lesson X-GC-1');
		expect(plan).toEqual({
			label: 'X-GC-1 Made-up lesson X-GC-1',
			depth: 2,
			planned: 60,
			first: 60,
			total: 80,
			students: 2
		});
	});

	it('counts in a module or the course only students who passed the whole of it', () => {
		const report = courseReport(
			[
				// A passed both plans: X-GC-1 on a repeat.
				lesson('a', 1, [line('t1', grade(2), { reason: 'skill' })], { durationMinutes: 50 }),
				lesson('a', 2, [line('t1', grade(3))], { durationMinutes: 40 }),
				lessonTwo('a', 3, 30),
				// B is part-way: X-GC-1 passed, X-GC-2 not yet.
				lesson('b', 1, [line('t1', grade(3))], { durationMinutes: 70 }),
				lessonTwo('b', 4, 45, grade(1))
			],
			outline,
			{
				label: 'X-GC',
				minStudents: 5,
				passes: { a: ['plan-x-gc-1', 'plan-x-gc-2'], b: ['plan-x-gc-1'] }
			}
		);

		expect(
			report.times.map((r) => [r.label, r.depth, r.planned, r.first, r.total, r.students])
		).toEqual([
			['X-GC', 0, 120, 80, 120, 1],
			['Made-up basics', 1, 120, 80, 120, 1],
			['X-GC-1 Made-up lesson X-GC-1', 2, 60, 60, 80, 2],
			['X-GC-2 Made-up lesson X-GC-2', 2, 60, 37.5, 37.5, 2]
		]);
	});

	it('counts a plan as passed from the request’s kept passes, as its page does', () => {
		const report = courseReport(
			[
				// A's pass on X-GC-1 is kept though the lesson that earned it reads below the
				// minimum now (incomplete), and a later repeat falls short: the rule run
				// afresh would not give the plan, the request's passes do.
				lesson('a', 5, [line('t1', grade(2), { reason: 'skill' })], { durationMinutes: 40 }),
				lesson('a', 6, [line('t1', grade(1), { reason: 'skill' })], { durationMinutes: 20 }),
				lessonTwo('a', 7, 30),
				// B's lesson meets the rule, but the request holds no pass on X-GC-1.
				lesson('b', 1, [line('t1', grade(3))]),
				lessonTwo('b', 2, 30)
			],
			outline,
			{
				label: 'X-GC',
				minStudents: 5,
				passes: { a: ['plan-x-gc-1', 'plan-x-gc-2'], b: ['plan-x-gc-2'] }
			}
		);

		expect(report.times.map((r) => [r.label, r.students])).toEqual([
			['X-GC', 1],
			['Made-up basics', 1],
			['X-GC-1 Made-up lesson X-GC-1', 2],
			['X-GC-2 Made-up lesson X-GC-2', 2]
		]);
		expect(report.times[0]).toMatchObject({ first: 70, total: 90 });
	});

	it('leaves a plan taken out of the edition out of the course, keeping its own row', () => {
		const removed = (student: string, day: number) =>
			lesson(student, day, [line('t1', grade(3))], {
				planId: 'plan-x-gc-0',
				planCode: 'X-GC-0',
				planTitle: 'Made-up lesson X-GC-0',
				durationMinutes: 25
			});
		const report = courseReport(
			[
				// A passed the plan before it was taken out, and both that remain.
				removed('a', 1),
				lesson('a', 2, [line('t1', grade(3))], { durationMinutes: 50 }),
				lessonTwo('a', 3, 30),
				// B started after: every plan of the edition as it is now, never the removed one.
				lesson('b', 4, [line('t1', grade(3))], { durationMinutes: 70 }),
				lessonTwo('b', 5, 40)
			],
			outline,
			{
				label: 'X-GC',
				minStudents: 5,
				passes: {
					a: ['plan-x-gc-0', 'plan-x-gc-1', 'plan-x-gc-2'],
					b: ['plan-x-gc-1', 'plan-x-gc-2']
				}
			}
		);

		expect(
			report.times.map((r) => [r.label, r.depth, r.planned, r.first, r.total, r.students])
		).toEqual([
			['X-GC', 0, 120, 95, 95, 2],
			['Made-up basics', 1, 120, 95, 95, 2],
			['X-GC-1 Made-up lesson X-GC-1', 2, 60, 60, 60, 2],
			['X-GC-2 Made-up lesson X-GC-2', 2, 60, 35, 35, 2],
			['X-GC-0 Made-up lesson X-GC-0', 1, null, 25, 25, 1]
		]);
	});

	it('gives no row to a module with only the rating exam', () => {
		const base = fakeEdition();
		const examOnly = outlineOf(
			fakeEdition({
				modules: [
					...base.modules,
					{
						id: 'module-exams',
						title: 'Made-up exams',
						description: '',
						lessonPlans: [fakeLessonPlan('X-GC-EX2', { isExam: true })]
					}
				]
			}),
			fakeCatalogue()
		);

		const report = courseReport([lesson('a', 1, [line('t1', grade(3))])], examOnly, {
			label: 'X-GC',
			minStudents: 5
		});

		expect(report.times.map((r) => r.label)).toEqual([
			'X-GC',
			'Made-up basics',
			'X-GC-1 Made-up lesson X-GC-1'
		]);
	});

	it('has no planned time while the CMS can’t be read', () => {
		const report = courseReport([lesson('a', 1, [line('t1', grade(3))])], null, {
			label: 'X-GC',
			passes: { a: ['plan-x-gc-1'] },
			minStudents: 5
		});

		expect(report.times.map((r) => [r.label, r.planned, r.first, r.students])).toEqual([
			['X-GC', null, 60, 1],
			['X-GC-1 Made-up lesson X-GC-1', null, 60, 1]
		]);
	});
});

describe('two editions', () => {
	it('report on the edition asked for alone', () => {
		const lessons = countedLessons(
			[
				lesson('a', 1, [line('t1', grade(1), { reason: 'skill' })]),
				lesson('b', 1, [line('t1', grade(4))], { editionId: 'x-gc-v2' })
			],
			'x-gc-v2',
			outline
		);
		const report = courseReport(lessons, outline, { label: 'X-GC', minStudents: 5 });

		expect(report.averages.summary).toEqual({ first: 4, latest: 4, grades: 1, below: 0 });
		expect(report.students).toBe(1);
	});
});

it('outlineOf reads the edition’s modules and plans, and the catalogue’s task areas', () => {
	const edition = fakeEdition({
		modules: [
			{
				id: 'm1',
				title: 'First',
				description: '',
				lessonPlans: [fakeLessonPlan('X-GC-1', { time: null })]
			}
		]
	});

	expect(outlineOf(edition, fakeCatalogue())).toEqual({
		modules: [
			{
				title: 'First',
				plans: [{ id: 'plan-x-gc-1', code: 'X-GC-1', time: null, isExam: false }]
			}
		],
		areas: { '1': 'Made-up clearances' }
	});
});
