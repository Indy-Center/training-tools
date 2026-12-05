/**
 * What a student's assigned teacher is told when another teacher covered a
 * session and filed its training report: by private Discord message through
 * larry (`$lib/server/notify`), once, after VATUSA has the report. A student
 * with no assigned teacher tells nobody, and neither does a report only
 * tested (`CTRS_SUBMIT=test` files nothing, so the caller never gets here).
 * Nothing here fails the filing.
 */
import type { Enrollment } from '$lib/db/schema/enrollments';
import type { Database } from '$lib/server/db';
import { notifyDirect, type DirectNotice, type DirectOutcome } from '$lib/server/notify';
import { getPeople } from '$lib/server/roster';
import { readTeachers, type IdentityReads } from '$lib/server/teachers';
import { teacherNamed } from '$lib/teachers';
import { vatusaControllerUrl } from '$lib/training-records';
import { teacherStudentField } from './notices';

/** What the message says of the report. */
export type CoverReport = {
	studentCid: string;
	studentName: string;
	/** The request's TRK key, so the student's name links to its page; null with no card. */
	issueKey: string | null;
	coverName: string;
	/** When the session started. */
	start: Date;
	/** The position logged on, as filed. */
	position: string;
};

/** `YYYY-MM-DD HH:MM Zulu`: the way VATUSA files a session's start. */
function zulu(at: Date): string {
	return `${at.toISOString().slice(0, 16).replace('T', ' ')} Zulu`;
}

/** The message: who covered, for whom, when and where, and VATUSA's records for the student. */
export function coverReportMessage(report: CoverReport): DirectNotice {
	return {
		title: `${report.coverName} filed a training report on ${report.studentName}`,
		summary: `${report.coverName} covered a session with your student ${report.studentName} and filed its training report with VATUSA.`,
		link: vatusaControllerUrl(report.studentCid),
		fields: [
			{
				label: 'Student',
				value: teacherStudentField(report.studentName, report.studentCid, report.issueKey)
			},
			{ label: 'Teacher', value: report.coverName },
			{ label: 'When', value: zulu(report.start) },
			{ label: 'Position', value: report.position }
		]
	};
}

/**
 * Tell the student's assigned teacher (the card's `Teacher`, matched as
 * everywhere by identity's initials) that a cover filed a report. Null when
 * nobody is assigned or the card's value is nobody's. Never throws.
 */
export async function tellCoverReport(
	db: Database,
	env: Partial<Env> | undefined,
	reads: IdentityReads,
	request: Pick<
		Enrollment,
		'id' | 'cid' | 'teacher' | 'teacherCid' | 'submittedName' | 'jiraIssueKey'
	>,
	filed: Pick<CoverReport, 'coverName' | 'start' | 'position'>
): Promise<DirectOutcome | null> {
	if (!request.teacher?.trim()) return null;
	try {
		const { teachers } = await readTeachers(db, reads);
		const assigned = teacherNamed(request, 'teacher', teachers);
		if (!assigned) {
			console.warn(
				`[training-tools] request ${request.id}: nobody to tell for the card's teacher "${request.teacher}"`
			);
			return null;
		}
		const people = await getPeople(db);
		const studentName = people.get(request.cid)?.name ?? request.submittedName ?? request.cid;
		return await notifyDirect(
			env,
			assigned.cid,
			coverReportMessage({
				...filed,
				studentCid: request.cid,
				studentName,
				issueKey: request.jiraIssueKey
			})
		);
	} catch (err) {
		console.error(
			`[training-tools] request ${request.id}: telling the assigned teacher failed`,
			err
		);
		return null;
	}
}
