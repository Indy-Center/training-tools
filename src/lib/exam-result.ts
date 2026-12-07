/**
 * The card comment `/teach`'s "Passed" and "Not passed" each leave
 * (decisions/0038); who may press the buttons is `mayRecordExam()`.
 */
import type { ExamResult } from './ctrs';
import { NOT_FILED_THROUGH_THE_APP } from './mark-training-complete';

/** The card comment, in place of the usual note: nothing was filed through the app. */
export function examResultNote(result: ExamResult, by: string): string {
	return result === 'passed'
		? `Rating exam marked passed by ${by} on /teach; ${NOT_FILED_THROUGH_THE_APP}.`
		: `Rating exam marked not passed by ${by} on /teach; ${NOT_FILED_THROUGH_THE_APP}.`;
}
