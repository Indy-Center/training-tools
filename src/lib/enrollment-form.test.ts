import { describe, expect, it } from 'vitest';
import {
	answersToFix,
	answersToFixTitle,
	dropEnrollDraft,
	ENROLL_DRAFT_KEY,
	enrollDraftFrom,
	firstCourse,
	focusTarget,
	keepDraftAndSignIn,
	REFUSAL_ID,
	showsAcademyNote,
	takeEnrollDraft,
	type DraftStorage
} from './enrollment-form';

describe('firstCourse', () => {
	it('chooses the one course on offer', () => {
		expect(firstCourse(['A-GC'], null)).toBe('A-GC');
	});

	it('chooses the first of two at load', () => {
		expect(firstCourse(['S-LC', 'A-GC'], undefined)).toBe('S-LC');
	});

	it('keeps the choice a refused form sent back', () => {
		expect(firstCourse(['S-LC', 'A-GC'], { values: { course: 'A-GC' } })).toBe('A-GC');
	});

	it('goes back to the first when a refused form sent none', () => {
		expect(firstCourse(['S-LC', 'A-GC'], { values: { course: '' } })).toBe('S-LC');
	});

	it('goes back to the first when what came back is no longer offered', () => {
		expect(firstCourse(['S-LC', 'A-GC'], { values: { course: 'E-RC' } })).toBe('S-LC');
	});
});

describe('showsAcademyNote', () => {
	it('shows for a course with a VATUSA Academy course', () => {
		expect(showsAcademyNote('S-LC')).toBe(true);
	});

	it('does not for one without', () => {
		expect(showsAcademyNote('A-GC')).toBe(false);
	});
});

describe('answersToFix', () => {
	const courses = ['S-LC', 'A-GC'];

	it('is empty with no answer from the action', () => {
		expect(answersToFix(null, courses)).toEqual([]);
	});

	it('is empty for a refusal of the whole form', () => {
		expect(
			answersToFix({ formError: 'You already have an open training request.' }, courses)
		).toEqual([]);
	});

	it('lists every field error in page order, each with the control it links to', () => {
		const form = {
			errors: {
				notificationPreference: 'Choose how training staff should contact you.',
				availability: 'Tell us roughly when you are available to train.',
				course: 'Choose the course you want to take.'
			},
			agreedError: 'Please confirm you have read what we ask of you.'
		};
		expect(answersToFix(form, courses)).toEqual([
			{ message: 'Choose the course you want to take.', controlId: 'course-S-LC' },
			{ message: 'Tell us roughly when you are available to train.', controlId: 'availability' },
			{ message: 'Choose how training staff should contact you.', controlId: 'contact-discord' },
			{ message: 'Please confirm you have read what we ask of you.', controlId: 'agreed' }
		]);
	});

	it('lists the agreement alone when it is the only answer to fix', () => {
		expect(
			answersToFix(
				{ errors: {}, agreedError: 'Please confirm you have read what we ask of you.' },
				courses
			)
		).toEqual([
			{ message: 'Please confirm you have read what we ask of you.', controlId: 'agreed' }
		]);
	});
});

describe('answersToFixTitle', () => {
	it('says one', () => {
		expect(answersToFixTitle(1)).toBe('One answer needs fixing');
	});

	it('counts more', () => {
		expect(answersToFixTitle(3)).toBe('3 answers need fixing');
	});
});

describe('focusTarget', () => {
	const courses = ['A-GC'];

	it('is nothing with no answer from the action', () => {
		expect(focusTarget(undefined, courses)).toBeNull();
	});

	it('is the first invalid control after field errors', () => {
		expect(
			focusTarget(
				{
					errors: { availability: 'Tell us roughly when you are available to train.' },
					agreedError: 'Please confirm you have read what we ask of you.'
				},
				courses
			)
		).toBe('availability');
	});

	it('is the refusal alone for a refusal of the whole form', () => {
		expect(
			focusTarget(
				{
					formError:
						"We couldn't check your controlling hours with VATSIM. Please try again in a few minutes."
				},
				courses
			)
		).toBe(REFUSAL_ID);
	});
});

describe('the draft kept across an expired sign-in', () => {
	function memory(
		initial: Record<string, string> = {}
	): DraftStorage & { items: Map<string, string> } {
		const items = new Map(Object.entries(initial));
		return {
			items,
			getItem: (key) => items.get(key) ?? null,
			setItem: (key, value) => void items.set(key, value),
			removeItem: (key) => void items.delete(key)
		};
	}
	const answers = {
		course: 'A-GC',
		availability: 'Weeknights after seven.',
		notificationPreference: 'discord',
		agreed: true
	};

	it('reads the answers from the submitted form', () => {
		const data = new FormData();
		data.set('course', 'A-GC');
		data.set('availability', 'Weeknights after seven.');
		data.set('notificationPreference', 'discord');
		data.set('agreed', 'on');
		expect(enrollDraftFrom(data)).toEqual(answers);
		expect(enrollDraftFrom(new FormData()).agreed).toBe(false);
	});

	// The form's page, with a query: the return URL is absolute and drops it.
	const pageUrl = new URL('https://training.example/?course=S2');
	const SIGN_IN = `/login?return_url=${encodeURIComponent('https://training.example/')}`;

	it('on a 401 saves the answers and goes to sign in, back to /', () => {
		const storage = memory();
		const go: string[] = [];
		const handled = keepDraftAndSignIn(
			{ type: 'error', status: 401 },
			answers,
			storage,
			(u) => go.push(u),
			pageUrl
		);
		expect(handled).toBe(true);
		expect(JSON.parse(storage.items.get(ENROLL_DRAFT_KEY) ?? '')).toEqual(answers);
		expect(go).toEqual([SIGN_IN]);
	});

	it('still goes to sign in when storage refuses the draft', () => {
		const go: string[] = [];
		const refusing = {
			...memory(),
			setItem: () => {
				throw new Error('full');
			}
		};
		keepDraftAndSignIn(
			{ type: 'error', status: 401 },
			answers,
			refusing,
			(u) => go.push(u),
			pageUrl
		);
		expect(go).toEqual([SIGN_IN]);
	});

	it.each([
		{ type: 'error', status: 500 },
		{ type: 'failure', status: 401 },
		{ type: 'success', status: 200 },
		{ type: 'redirect', status: 303 }
	])('leaves a $type result with status $status alone', (result) => {
		const storage = memory();
		const go: string[] = [];
		expect(keepDraftAndSignIn(result, answers, storage, (u) => go.push(u), pageUrl)).toBe(false);
		expect(storage.items.size).toBe(0);
		expect(go).toEqual([]);
	});

	it('restores the answers once and deletes the key', () => {
		const storage = memory({ [ENROLL_DRAFT_KEY]: JSON.stringify(answers) });
		expect(takeEnrollDraft(storage)).toEqual(answers);
		expect(storage.items.has(ENROLL_DRAFT_KEY)).toBe(false);
		expect(takeEnrollDraft(storage)).toBeNull();
	});

	it('falls back to the first course when the kept one is no longer offered', () => {
		const draft = takeEnrollDraft(
			memory({ [ENROLL_DRAFT_KEY]: JSON.stringify({ ...answers, course: 'E-RC' }) })
		);
		expect(firstCourse(['S-LC', 'A-GC'], { values: draft ?? undefined })).toBe('S-LC');
		expect(firstCourse(['S-LC', 'A-GC'], { values: { course: 'A-GC' } })).toBe('A-GC');
	});

	it('keeps only its own fields, as the right kinds, and deletes a broken draft', () => {
		const storage = memory({
			[ENROLL_DRAFT_KEY]: JSON.stringify({
				...answers,
				notificationPreference: 'pigeon',
				agreed: 'yes',
				extra: 1
			})
		});
		expect(takeEnrollDraft(storage)).toEqual({
			...answers,
			notificationPreference: '',
			agreed: false
		});
		const broken = memory({ [ENROLL_DRAFT_KEY]: '{nope' });
		expect(takeEnrollDraft(broken)).toBeNull();
		expect(broken.items.size).toBe(0);
	});

	it('drops the draft unused for a page without the form', () => {
		const storage = memory({ [ENROLL_DRAFT_KEY]: JSON.stringify(answers) });
		dropEnrollDraft(storage);
		expect(storage.items.size).toBe(0);
		dropEnrollDraft(null);
	});
});
