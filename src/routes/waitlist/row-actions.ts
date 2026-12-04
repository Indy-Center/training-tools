import type { StaffAction } from '$lib/staff-actions';
import type { WaitlistRow } from '$lib/waitlist';

/** What deciding a row's actions reads of it. */
export type RowFacts = Pick<
	WaitlistRow,
	| 'offers'
	| 'gate'
	| 'teachers'
	| 'exam'
	| 'vatusaAssignedOn'
	| 'vatusaCompletedOn'
	| 'mayKeepInLine'
	| 'keptInLineBy'
	| 'choices'
	| 'place'
>;

/** The teacher step in a row: give one, change one, or why none can be given yet. */
export type TeacherStep =
	{ kind: 'assign' } | { kind: 'change' } | { kind: 'waiting'; words: string };

/** The menu's rows, in the order it lists them. */
export type MenuAction = Extract<
	StaffAction,
	| 'stopKeepingInLine'
	| 'keepInLine'
	| 'changeCourse'
	| 'changeNextLesson'
	| 'place'
	| 'editAvailability'
	| 'withdrawStudent'
	| 'removeStudent'
>;

/**
 * What `/waitlist` offers on one row, read only from the row's `offers` (the
 * student-actions module's `staffOffers()`) and what each step needs besides
 * its stage: a VATUSA course passed and a teacher to choose, someone off the
 * home roster, a lesson plan to change to. Nothing here decides a stage.
 */
export function rowActions(row: RowFacts): {
	teacher: TeacherStep | null;
	menu: MenuAction[];
	vatusa: 'assignVatusa' | 'completeVatusa' | null;
} {
	const { offers } = row;

	let teacher: TeacherStep | null = null;
	if (offers.changeTeacher) teacher = { kind: 'change' };
	else if (offers.assignTeacher) {
		if (!row.gate.open) {
			teacher = {
				kind: 'waiting',
				words:
					row.gate.reason === 'not-assigned'
						? 'After the VATUSA course'
						: 'Once the VATUSA course is passed'
			};
		} else if (row.teachers.length === 0) {
			teacher = { kind: 'waiting', words: 'No active teacher is qualified for this course' };
		} else teacher = { kind: 'assign' };
	}

	const menu: MenuAction[] = [];
	// Roster removal's exemption: only while it applies (decisions/0037).
	if (row.keptInLineBy) {
		if (offers.stopKeepingInLine) menu.push('stopKeepingInLine');
	} else if (row.mayKeepInLine && offers.keepInLine) menu.push('keepInLine');
	if (offers.changeCourse) menu.push('changeCourse');
	if (offers.changeNextLesson && row.choices.length > 0) menu.push('changeNextLesson');
	// Place: where the stage offers it and the edition's plans were read (`staffPlacing()`).
	if (offers.place && row.place) menu.push('place');
	for (const action of ['editAvailability', 'withdrawStudent', 'removeStudent'] as const) {
		if (offers[action]) menu.push(action);
	}

	let vatusa: 'assignVatusa' | 'completeVatusa' | null = null;
	if (row.exam && !row.vatusaCompletedOn) {
		const next = row.vatusaAssignedOn ? 'completeVatusa' : 'assignVatusa';
		if (offers[next]) vatusa = next;
	}

	return { teacher, menu, vatusa };
}
