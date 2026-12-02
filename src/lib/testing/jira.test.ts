import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	JiraError,
	jiraRequest,
	resolveJiraConfig,
	type JiraConfig
} from '$lib/server/jira/client';
import { fetchCard, fetchTransitions } from '$lib/server/jira/card';
import { commentOnIssue, transitionIssueToStatus } from '$lib/server/jira/enrollment';
import { fetchSelectOptions, updateIssueFields } from '$lib/server/jira/progress';
import { fetchStatusSince, searchEnrollmentIssues } from '$lib/server/jira/issues';
import { RE_INSTRUCTOR_FIELD, TEACHER_FIELD, textareaText } from '$lib/server/jira/status';
import { routeFetch } from './fetch';
import { fakeBoard, JIRA_ENV } from './jira';

const config = resolveJiraConfig(JIRA_ENV as unknown as Partial<Env>) as JiraConfig;
const UPDATED = '2026-10-20T14:00:00.000Z';

function board(...args: Parameters<typeof fakeBoard>) {
	const trk = fakeBoard(...args);
	vi.stubGlobal('fetch', routeFetch(trk));
	return trk;
}

beforeEach(() => {
	vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe('fakeBoard', () => {
	it('reads a card back with its status, fields and updated time', async () => {
		board({
			'TRK-7': {
				status: 'In Training',
				updated: UPDATED,
				fields: { [TEACHER_FIELD]: { value: 'QX' } }
			}
		});

		const card = await fetchCard(config, 'TRK-7');

		expect(card).toMatchObject({ status: 'In Training', teacher: 'QX', reInstructor: null });
	});

	it('moves a card: the read-back sees the new status, a later updated time and the change', async () => {
		const trk = board({ 'TRK-7': { status: 'In Training', updated: UPDATED } });

		await transitionIssueToStatus(config, 'TRK-7', 'Rating Exam');

		expect(trk.card('TRK-7')).toMatchObject({
			status: 'Rating Exam',
			updated: '2026-10-20T14:01:00.000Z'
		});
		expect(trk.moves()).toEqual([{ issue: 'TRK-7', id: '13', to: 'Rating Exam' }]);
		expect(await fetchStatusSince(config, 'TRK-7')).toEqual(new Date('2026-10-20T14:01:00.000Z'));
	});

	it('refuses a move with a 400 after refuseMoves(), leaving the card where it was', async () => {
		const trk = board({ 'TRK-7': { status: 'In Training', updated: UPDATED } });
		trk.refuseMoves('Fill in Training Completed first');

		const move = transitionIssueToStatus(config, 'TRK-7', 'Rating Exam');

		await expect(move).rejects.toThrow(JiraError);
		await expect(move).rejects.toMatchObject({ status: 400 });
		await expect(move).rejects.toThrow('Fill in Training Completed first');
		expect(trk.card('TRK-7')).toEqual({ status: 'In Training', updated: UPDATED, fields: {} });
		expect(trk.moves()).toEqual([]);
	});

	it('refuses a move to a transition it does not offer now', async () => {
		const trk = board({ 'TRK-7': { status: 'Removed' } }, { transitions: [] });

		await expect(transitionIssueToStatus(config, 'TRK-7', 'Waitlist')).rejects.toThrow(
			'No transition to "Waitlist" from TRK-7\'s current status. Available: (none)'
		);
		const direct = await fetch(`${JIRA_ENV.JIRA_BASE_URL}/rest/api/3/issue/TRK-7/transitions`, {
			method: 'POST',
			body: JSON.stringify({ transition: { id: '11' } })
		});
		expect(direct.status).toBe(400);
		expect(trk.card('TRK-7')?.status).toBe('Removed');
	});

	it('offers the transitions a test gives, by the card it is asked about', async () => {
		board(
			{ 'TRK-7': { status: 'Removed' } },
			{
				transitions: (card) =>
					card.status === 'Removed'
						? [{ id: '91', name: 'Restore to Waitlist', to: { id: '1', name: 'Waitlist' } }]
						: []
			}
		);

		expect(await fetchTransitions(config, 'TRK-7')).toEqual([
			{ id: '91', name: 'Restore to Waitlist', to: 'Waitlist' }
		]);
	});

	it('writes fields, reading a select written by id back with its value', async () => {
		const trk = board(
			{ 'TRK-7': { status: 'Rating Exam', updated: UPDATED } },
			{ options: { [RE_INSTRUCTOR_FIELD]: ['QX', 'ZY', 'VATUSA'] } }
		);

		expect(await fetchSelectOptions(config, 'TRK-7', RE_INSTRUCTOR_FIELD)).toEqual([
			{ id: '100', value: 'QX' },
			{ id: '101', value: 'ZY' },
			{ id: '102', value: 'VATUSA' }
		]);
		await updateIssueFields(config, 'TRK-7', { [RE_INSTRUCTOR_FIELD]: { id: '101' } });

		expect(trk.writes('TRK-7')).toEqual([{ [RE_INSTRUCTOR_FIELD]: { id: '101' } }]);
		expect((await fetchCard(config, 'TRK-7')).reInstructor).toBe('ZY');
		expect(trk.card('TRK-7')?.updated).toBe('2026-10-20T14:01:00.000Z');
	});

	it('keeps comments, seeded and posted, newest first', async () => {
		const trk = board({
			'TRK-7': {
				status: 'In Training',
				updated: UPDATED,
				comments: [{ text: 'Seeded note.', author: 'Pat Example', created: UPDATED }]
			}
		});

		await commentOnIssue(config, 'TRK-7', 'First line.\nSecond line.');

		expect(trk.comments('TRK-7')).toEqual(['First line.\nSecond line.']);
		const { comments } = await jiraRequest<{
			comments: { author: { displayName: string }; body: unknown }[];
		}>(config, '/issue/TRK-7/comment', { method: 'GET' });
		expect(
			comments.map(({ author, body }) => ({ author: author.displayName, text: textareaText(body) }))
		).toEqual([
			{ author: 'Training Bot', text: 'First line.\nSecond line.' },
			{ author: 'Pat Example', text: 'Seeded note.' }
		]);
	});

	it('searches every card, or the ones `search` picks', async () => {
		board(
			{ 'TRK-7': { status: 'In Training' }, 'TRK-8': { status: 'Waitlist' } },
			{ search: () => ['TRK-8'] }
		);

		const found = await searchEnrollmentIssues(config, null);

		expect(found.issues.map((issue) => [issue.key, issue.fields?.status?.name])).toEqual([
			['TRK-8', 'Waitlist']
		]);
	});

	it('answers 404 for a card it does not hold', async () => {
		const trk = board();

		await expect(fetchCard(config, 'TRK-404')).rejects.toMatchObject({ status: 404 });
		expect(trk.calls).toHaveLength(1);
		expect(trk.calls[0]).toMatchObject({ method: 'GET', key: 'TRK-404', accepted: false });
	});

	it('fails the calls a test picks, with a status or at the network', async () => {
		const trk = board({ 'TRK-7': { status: 'In Training' } });
		trk.fail((call) => call.rest === '/comment', 500, 'Jira is having a moment');
		trk.fail((call) => call.method === 'PUT', 'down');

		await expect(commentOnIssue(config, 'TRK-7', 'Hello')).rejects.toThrow(
			'returned 500: {"errorMessages":["Jira is having a moment"],"errors":{}}'
		);
		await expect(updateIssueFields(config, 'TRK-7', {})).rejects.toThrow(
			'Jira request failed: fetch failed'
		);
		expect(trk.comments()).toEqual([]);
		expect(trk.writes()).toEqual([]);
		expect(await fetchCard(config, 'TRK-7')).toMatchObject({ status: 'In Training' });
	});

	it('runs onCall before answering: another admin moving the card in between', async () => {
		let first = true;
		const trk = board(
			{ 'TRK-7': { status: 'Waitlist' } },
			{
				onCall: async (call) => {
					if (call.rest === '/transitions' && call.method === 'GET' && first) {
						first = false;
						await trk.fetch(`${JIRA_ENV.JIRA_BASE_URL}/rest/api/3/issue/TRK-7/transitions`, {
							method: 'POST',
							body: JSON.stringify({ transition: { id: '12' } })
						});
					}
				}
			}
		);

		await expect(transitionIssueToStatus(config, 'TRK-7', 'In Training')).rejects.toThrow(
			'No transition to "In Training"'
		);
		expect(trk.moves('TRK-7')).toEqual([{ issue: 'TRK-7', id: '12', to: 'In Training' }]);
	});
});

describe('routeFetch', () => {
	it('throws for an origin no fake serves', async () => {
		vi.stubGlobal('fetch', routeFetch(fakeBoard()));
		await expect(fetch('https://example.com/anything')).rejects.toThrow(
			'unexpected request to https://example.com/anything'
		);
	});
});
