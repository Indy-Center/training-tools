import { describe, expect, it } from 'vitest';
import { savedNotice } from './gradesheet-saved-notice';

describe('savedNotice', () => {
	it('names the student, and says nothing of the card when no move is stopped', () => {
		expect(savedNotice('Jo Rivera', false)).toBe(
			'Saved, and Jo Rivera has been told if they asked for Discord messages. Jo Rivera’s next lesson doesn’t change here.'
		);
	});

	it('adds the stopped sentence after a space', () => {
		expect(savedNotice('Jo Rivera', true)).toBe(
			'Saved, and Jo Rivera has been told if they asked for Discord messages. Jo Rivera’s next lesson doesn’t change here. The card move waiting on this pass is stopped.'
		);
	});
});
