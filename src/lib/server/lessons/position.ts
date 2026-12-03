/**
 * The position Finish offers first (courseware 0052), by where the lesson
 * was taught. Always one of the positions Finish offers, or null: a wrong
 * preset may be filed unnoticed, so anything unsure presets nothing and the
 * teacher picks.
 */
import type { LessonLocationCode } from '$lib/db/schema/lessons';
import { classroomPosition, endedAroundLesson, positionOf } from '$lib/lesson-finish';
import { fetchConnectedCallsign, fetchLastAtcSession } from '$lib/server/vatsim';

export type PositionPresetInput = {
	location: LessonLocationCode;
	/** The student, for a live lesson's lookups. */
	cid: string;
	/** The sweatbox scenario chosen, if any. */
	scenario: { studentPosition: string } | null;
	/** The plan's scenarios in use, for a classroom lesson. */
	planScenarios: readonly { studentPosition: string }[];
	/** The catalogue's positions, which a scenario's names by id. */
	catalogue: readonly { id: string; callsign: string }[];
	/** The positions Finish offers (`positionChoices`). */
	positions: readonly string[];
	/** The lesson's start, and its end; null when Finish has no end for it. */
	start: Date;
	end: Date | null;
};

/**
 * - **Sweatbox:** the scenario's student position.
 * - **Live:** the student's connection now, from VATSIM's member status; when
 *   they are offline, their last finished session if it ended within an hour
 *   of the lesson, start to end. A connection or a session Finish doesn't
 *   offer presets nothing, and so does VATSIM failing to answer.
 * - **Classroom:** `ZID_` and the type, when the plan's scenarios all have one.
 */
export async function presetPosition(input: PositionPresetInput): Promise<string | null> {
	const { positions } = input;
	const callsignOf = (id: string) =>
		input.catalogue.find((position) => position.id === id)?.callsign ?? null;

	if (input.location === 'sweatbox') {
		const callsign = input.scenario ? callsignOf(input.scenario.studentPosition) : null;
		return callsign ? positionOf(callsign, positions) : null;
	}

	if (input.location === 'classroom') {
		return classroomPosition(
			input.planScenarios.map((scenario) => callsignOf(scenario.studentPosition)),
			positions
		);
	}

	const connected = await fetchConnectedCallsign(input.cid);
	if (connected === undefined) return null;
	if (connected !== null) return positionOf(connected, positions);

	if (!input.end) return null;
	const last = await fetchLastAtcSession(input.cid);
	if (!last?.end) return null;
	const ended = new Date(last.end);
	if (Number.isNaN(ended.getTime()) || !endedAroundLesson(ended, input.start, input.end)) {
		return null;
	}
	return positionOf(last.callsign, positions);
}
