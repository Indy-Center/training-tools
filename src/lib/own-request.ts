/**
 * A student's own open request as `/` shows it (decision 0051): the lessons
 * part, built from the kept edition and the gradesheets. Plain functions; the
 * load is `loadOwnRequest()` in `$lib/server/enrollments/own-request.ts`.
 *
 * No task information goes on the page, ever: the library has the tasks and
 * the gradesheet the grades. Nor teacher notes, outline bodies or resources
 * for teachers only.
 */
import { isLinkable } from '$lib/components/lessons/task-rows';
import { LIBRARY_URL } from '$lib/config';
import type { LessonResult } from '$lib/passing';
import type { LessonPlan, OutlineItem } from '$lib/server/cms/courseware-schema';

/** An outline item's title, and its own items: nested, unnumbered, nothing else. */
export type OutlineTitle = { title: string; items: OutlineTitle[] };

/** A lesson plan resource a student may open. */
export type StudentResource = {
	title: string;
	url: string;
	/** Whether the page draws it as a link: only an absolute `https:` address is. */
	linked: boolean;
};

/** The student's next lesson, to prepare for. */
export type NextLesson = {
	code: string;
	title: string;
	/** Planned minutes, if the plan says. */
	minutes: number | null;
	/** The plan has been taught before: a lesson on it was filed. */
	repeat: boolean;
	outline: OutlineTitle[];
	resources: StudentResource[];
	libraryUrl: string;
};

/** The student's latest lesson, to review. */
export type LastLesson = {
	/** The gradesheet's id. */
	id: string;
	code: string;
	title: string;
	/** The lesson's start. */
	on: Date;
	/** Who taught it, by name; null when the roster has none. */
	teacher: string | null;
	/** The teacher's general comments; null when there are none. */
	comments: string | null;
	/** Its result as its gradesheet keeps it, from `$lib/passing` when it was filed. */
	result: LessonResult;
};

/** The lessons part of the page; each null where it doesn't apply. */
export type OwnLessons = {
	last: LastLesson | null;
	/** In training only, while gradesheets haven't ended and the edition can be read. */
	next: NextLesson | null;
	/** At the rating exam: the exam's lesson plan in the library. */
	examUrl: string | null;
	/** The kept edition couldn't be read (the CMS down, with no copy). */
	unreadable: boolean;
};

export const NO_LESSONS: OwnLessons = { last: null, next: null, examUrl: null, unreadable: false };

/** An outline as titles alone. */
export function outlineTitles(items: readonly OutlineItem[]): OutlineTitle[] {
	return items.map((item) => ({ title: item.title, items: outlineTitles(item.items) }));
}

/** A plan's resources a student may open: not those for teachers only. */
export function studentResources(plan: Pick<LessonPlan, 'resources'>): StudentResource[] {
	return plan.resources
		.filter((resource) => !resource.teacherOnly)
		.map(({ title, url }) => ({ title, url, linked: isLinkable(url) }));
}

/** A course's page in the library. */
export function libraryCourseUrl(course: string): string {
	return `${LIBRARY_URL}/courses/${encodeURIComponent(course)}`;
}

/** A lesson plan's page in the library. */
export function libraryPlanUrl(course: string, planId: string): string {
	return `${libraryCourseUrl(course)}/lesson-plans/${encodeURIComponent(planId)}`;
}
