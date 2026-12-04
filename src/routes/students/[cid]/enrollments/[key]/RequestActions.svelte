<script lang="ts">
	import { enhance } from '$app/forms';
	import { invalidateAll } from '$app/navigation';
	import type { SubmitFunction } from '@sveltejs/kit';
	import {
		Alert,
		Button,
		Checkbox,
		DropdownMenu,
		DropdownMenuItem,
		Field,
		Modal,
		Select,
		Textarea,
		confirmAction,
		toast
	} from '@indy-center/centerline-svelte';
	import type { RemovalReasonChoice } from '$lib/card-page';
	import ReleaseExamDialog from '$lib/components/teachers/ReleaseExamDialog.svelte';
	import { COURSES } from '$lib/courses';
	import { courseChangeWarnings } from '$lib/course-change';
	import { SAY_WHY } from '$lib/placing';
	import { slotsLabel, type WaitlistRow } from '$lib/waitlist';
	import { rowActions, type MenuAction } from '../../../../waitlist/row-actions';

	/**
	 * `/waitlist`'s actions for one open request, in the page's header: giving
	 * them a teacher or changing it, then the rest behind the arrow (the VATUSA
	 * course, keeping in line, Change course, Change next lesson, placing at a
	 * lesson plan, discarding an open lesson for a training admin, withdrawing,
	 * removing), each where `/waitlist`'s `rowActions()` offers it, but Edit
	 * availability. The same named actions, posted to this page.
	 */
	let {
		row,
		removalReasons,
		place = null,
		placedCode = null,
		allow = null,
		openLessons = [],
		release = false
	}: {
		row: WaitlistRow;
		/** What Remove asks for. */
		removalReasons: RemovalReasonChoice[];
		/** Place at a lesson plan's choices and the request's revision, where it is offered. */
		place?: { choices: { id: string; code: string; title: string }[]; revision: number } | null;
		/** The plan the latest placing was at, which Start at begins on. */
		placedCode?: string | null;
		/** Allow an examiner: the teachers to choose from, where a training admin is offered it. */
		allow?: { choices: { cid: string; name: string }[] } | null;
		/** The lessons open on the request, each of which a training admin may discard; empty for anyone else. */
		openLessons?: { id: string; code: string | null; teacher: string }[];
		/** Release this exam: a training admin, or the examiner the card names. */
		release?: boolean;
	} = $props();

	let releasing = $state(false);

	let busy = $state(false);
	let choosing = $state(false);
	let removing = $state(false);
	let placing = $state(false);
	let teacher = $state('');
	let reason = $state('');
	let startAt = $state('');
	let why = $state('');
	let triedPlace = $state(false);
	let allowing = $state(false);
	let allowTeacher = $state('');
	let approved = $state(false);
	let triedAllow = $state(false);
	const forms: Record<string, HTMLFormElement> = $state({});

	/** What `/waitlist` offers on the request's row, decided as the sheet decides it. */
	const offered = $derived(rowActions(row));
	/** On the waitlist they get a teacher; past it the one they have is changed. */
	const teacherAction = $derived(row.status === 'waitlist' ? 'assignTeacher' : 'changeTeacher');
	const mayChooseTeacher = $derived(
		offered.teacher?.kind === 'assign' || offered.teacher?.kind === 'change'
	);
	const offers = (action: MenuAction) => offered.menu.includes(action);

	let changingCourse = $state(false);
	let newCourse = $state('');
	let changingNext = $state(false);
	let nextPlan = $state('');
	const losses = $derived(newCourse === '' ? [] : courseChangeWarnings(row, newCourse));

	function changeNext() {
		nextPlan =
			(row.choices.find((choice) => choice.code === row.lesson?.code) ?? row.choices[0])?.id ?? '';
		changingNext = true;
	}

	const submitted: SubmitFunction = () => {
		busy = true;
		return async ({ result, update }) => {
			if (result.type === 'success' && typeof result.data?.sheetDone === 'string') {
				toast('success', result.data.sheetDone);
			}
			await update();
			// A refused step can still have changed what is on the card.
			if (result.type !== 'success') await invalidateAll();
			choosing = false;
			removing = false;
			placing = false;
			changingCourse = false;
			changingNext = false;
			allowing = false;
			busy = false;
		};
	};

	/** Place: a reason is asked for before anything is posted. */
	const placeSubmitted: SubmitFunction = (input) => {
		triedPlace = true;
		if (!why.trim()) {
			input.cancel();
			return;
		}
		return submitted(input);
	};

	/** Allow an examiner: a teacher and the confirmation are asked for before anything is posted. */
	const allowSubmitted: SubmitFunction = (input) => {
		triedAllow = true;
		if (!allowTeacher || !approved) {
			input.cancel();
			return;
		}
		return submitted(input);
	};

	function chooseAllow() {
		allowTeacher = '';
		approved = false;
		triedAllow = false;
		allowing = true;
	}

	/** Start at begins on the plan of the latest placing, else the second plan, as drawn. */
	function choosePlace() {
		const choices = place?.choices ?? [];
		startAt =
			choices.find((choice) => choice.code === placedCode)?.id ??
			(choices[1] ?? choices[0])?.id ??
			'';
		why = '';
		triedPlace = false;
		placing = true;
	}

	/** Post one of the simple actions, asking first where `/waitlist` asks. */
	async function post(
		action: string,
		question?: { title: string; message?: string; confirmLabel: string }
	) {
		if (question && !(await confirmAction({ message: '', ...question }))) return;
		forms[action]?.requestSubmit();
	}

	/** Discard an open lesson, once confirmed: its teacher's grades and comments go. */
	async function discardLesson(lesson: { id: string; code: string | null; teacher: string }) {
		const on = lesson.code ? ` on ${lesson.code}` : '';
		const confirmed = await confirmAction({
			title: 'Discard this open lesson?',
			message: `${lesson.teacher}’s grades and comments${on} are deleted, and they are told. Nothing is filed.`,
			confirmLabel: 'Discard lesson',
			danger: true
		});
		if (confirmed) forms[`discard-${lesson.id}`]?.requestSubmit();
	}

	function chooseTeacher() {
		teacher = row.teachers.some((choice) => choice.cid === row.teacherCid)
			? (row.teacherCid ?? '')
			: '';
		choosing = true;
	}
</script>

{#each ['assignVatusa', 'completeVatusa', 'keepInLine', 'stopKeepingInLine', 'withdrawStudent'] as action (action)}
	<form
		method="POST"
		action="?/{action}"
		class="hidden"
		bind:this={forms[action]}
		use:enhance={submitted}
	>
		<input type="hidden" name="id" value={row.id} />
	</form>
{/each}

{#each openLessons as lesson (lesson.id)}
	<form
		method="POST"
		action="?/discardLesson"
		class="hidden"
		bind:this={forms[`discard-${lesson.id}`]}
		use:enhance={submitted}
	>
		<input type="hidden" name="id" value={row.id} />
		<input type="hidden" name="lesson" value={lesson.id} />
	</form>
{/each}

<div class="flex">
	{#if mayChooseTeacher}
		<Button variant="secondary" class="rounded-r-none" disabled={busy} onclick={chooseTeacher}>
			{row.status === 'waitlist' ? 'Assign teacher' : 'Change teacher'}
		</Button>
	{/if}
	<DropdownMenu
		label="More actions for {row.name}"
		text={mayChooseTeacher ? undefined : 'Actions'}
		attached={mayChooseTeacher}
		variant="secondary"
		disabled={busy}
	>
		{#if offered.vatusa === 'completeVatusa'}
			<DropdownMenuItem
				onclick={() =>
					post('completeVatusa', {
						title: `Manually mark the VATUSA ${row.exam} course as passed for ${row.name}?`,
						confirmLabel: 'Mark passed'
					})}
			>
				Mark {row.exam} passed
			</DropdownMenuItem>
		{:else if offered.vatusa === 'assignVatusa'}
			<DropdownMenuItem
				onclick={() =>
					post('assignVatusa', {
						title: `Assign the VATUSA ${row.exam} course to ${row.name}?`,
						confirmLabel: `Assign ${row.exam}`
					})}
			>
				Assign {row.exam}
			</DropdownMenuItem>
		{/if}
		{#if offers('stopKeepingInLine')}
			<DropdownMenuItem
				onclick={() =>
					post('stopKeepingInLine', {
						title: `Stop keeping ${row.name} in line?`,
						message:
							'If they have been off the home roster for 24 hours, the next pass removes their request, and closes it for good if it has been 30 days.',
						confirmLabel: 'Stop keeping in line'
					})}
			>
				Stop keeping in line
			</DropdownMenuItem>
		{:else if offers('keepInLine')}
			<DropdownMenuItem onclick={() => post('keepInLine')}>Keep in line</DropdownMenuItem>
		{/if}
		{#if offers('changeCourse')}
			<DropdownMenuItem
				onclick={() => {
					newCourse = '';
					changingCourse = true;
				}}
			>
				Change course
			</DropdownMenuItem>
		{/if}
		{#if offers('changeNextLesson')}
			<DropdownMenuItem onclick={changeNext}>Change next lesson</DropdownMenuItem>
		{/if}
		{#if place}
			<DropdownMenuItem onclick={choosePlace}>Place at a lesson plan</DropdownMenuItem>
		{/if}
		{#if allow}
			<DropdownMenuItem onclick={chooseAllow}>Allow an examiner</DropdownMenuItem>
		{/if}
		{#if release}
			<DropdownMenuItem onclick={() => (releasing = true)}>Release this exam</DropdownMenuItem>
		{/if}
		{#each openLessons as lesson (lesson.id)}
			<!-- Several open: each its own item, saying whose. -->
			<DropdownMenuItem onclick={() => discardLesson(lesson)}>
				Discard the open lesson{#if openLessons.length > 1}: {lesson.code
						? `${lesson.code}, `
						: ''}{lesson.teacher}{/if}
			</DropdownMenuItem>
		{/each}
		<!-- No Edit availability here, though `/waitlist`'s menu has it: the Training panel takes it. -->
		{#if offers('withdrawStudent')}
			<DropdownMenuItem
				onclick={() =>
					post('withdrawStudent', {
						title: `Withdraw ${row.name} from ${row.courseName}?`,
						confirmLabel: 'Withdraw'
					})}
			>
				Withdraw
			</DropdownMenuItem>
		{/if}
		{#if offers('removeStudent')}
			<DropdownMenuItem
				onclick={() => {
					reason = '';
					removing = true;
				}}
			>
				Remove
			</DropdownMenuItem>
		{/if}
	</DropdownMenu>
</div>

<Modal
	bind:open={choosing}
	title={row.status === 'waitlist'
		? `Assign ${row.name} a teacher`
		: `Change ${row.name}'s teacher?`}
>
	<form
		id="teacher-form"
		method="POST"
		action="?/{teacherAction}"
		use:enhance={submitted}
		class="flex flex-col gap-6"
	>
		<input type="hidden" name="id" value={row.id} />
		<Field label="Teacher" required>
			{#snippet children(control)}
				<Select {...control} name="teacher" bind:value={teacher}>
					<option value="" disabled>{row.teacher ?? 'Choose a teacher'}</option>
					{#each row.teachers as choice (choice.cid)}
						<option value={choice.cid}>{choice.label} {slotsLabel(choice.slots)}</option>
					{/each}
				</Select>
			{/snippet}
		</Field>
	</form>
	{#snippet actions()}
		<Button variant="secondary" onclick={() => (choosing = false)}>Cancel</Button>
		<Button type="submit" form="teacher-form" {busy} busyLabel="Saving" disabled={!teacher}>
			{row.status === 'waitlist' ? 'Assign' : 'Change'}
		</Button>
	{/snippet}
</Modal>

{#if place}
	<Modal bind:open={placing} title="Place at a lesson plan: {row.name}">
		<!-- novalidate: an empty Why shows "Say why." rather than the browser's own bubble. -->
		<form
			id="place-form"
			method="POST"
			action="?/place"
			novalidate
			use:enhance={placeSubmitted}
			class="flex flex-col gap-4"
		>
			<input type="hidden" name="id" value={row.id} />
			<input type="hidden" name="revision" value={place.revision} />
			<Field label="Start at">
				{#snippet children(control)}
					<Select {...control} name="plan" bind:value={startAt}>
						{#each place.choices as choice (choice.id)}
							<option value={choice.id}>{choice.code} {choice.title}</option>
						{/each}
					</Select>
				{/snippet}
			</Field>
			<Field
				label="Why"
				required
				hint="Staff see this; the student sees only that they were placed."
				error={triedPlace && !why.trim() ? SAY_WHY : undefined}
			>
				{#snippet children(control)}
					<Textarea {...control} name="why" rows={3} bind:value={why} />
				{/snippet}
			</Field>
		</form>
		{#snippet actions()}
			<Button variant="secondary" onclick={() => (placing = false)}>Cancel</Button>
			<Button type="submit" form="place-form" {busy} busyLabel="Placing">Place</Button>
		{/snippet}
	</Modal>
{/if}

{#if release}
	<ReleaseExamDialog bind:open={releasing} bind:busy enrollmentId={row.id} student={row.name} />
{/if}

{#if allow}
	<Modal bind:open={allowing} title="Allow an examiner: {row.name}">
		<!-- novalidate: empty fields show their own words rather than the browser's bubble. -->
		<form
			id="allow-form"
			method="POST"
			action="?/allowExaminer"
			novalidate
			use:enhance={allowSubmitted}
			class="flex flex-col gap-4"
		>
			<input type="hidden" name="id" value={row.id} />
			{#if allow.choices.length > 0}
				<Field
					label="Teacher"
					required
					error={triedAllow && !allowTeacher ? 'Choose a teacher.' : undefined}
				>
					{#snippet children(control)}
						<Select {...control} name="teacher" bind:value={allowTeacher}>
							<option value="">Choose a teacher</option>
							{#each allow.choices as choice (choice.cid)}
								<option value={choice.cid}>{choice.name}</option>
							{/each}
						</Select>
					{/snippet}
				</Field>
				<Checkbox
					label="The Deputy Director Training Services approved this, for this exam"
					name="approved"
					bind:checked={approved}
					error={triedAllow && !approved ? 'Confirm the approval first.' : undefined}
				/>
			{:else}
				<p>No teacher needs allowing: everyone who may be asked can examine.</p>
			{/if}
		</form>
		{#snippet actions()}
			<Button variant="secondary" onclick={() => (allowing = false)}>Cancel</Button>
			{#if allow.choices.length > 0}
				<Button type="submit" form="allow-form" {busy} busyLabel="Saving">Allow</Button>
			{/if}
		{/snippet}
	</Modal>
{/if}

{#if offers('changeCourse')}
	<Modal bind:open={changingCourse} title="Change course: {row.name}" size="sm">
		<form
			id="course-form"
			method="POST"
			action="?/changeCourse"
			use:enhance={submitted}
			class="flex flex-col gap-6"
		>
			<input type="hidden" name="id" value={row.id} />
			<Field
				label="New course"
				hint="{row.name} keeps their date joined and their place in line."
				required
			>
				{#snippet children(control)}
					<Select {...control} name="course" bind:value={newCourse}>
						<option value="" disabled>Choose a course</option>
						{#each COURSES.filter((course) => course.code !== row.course) as course (course.code)}
							<option value={course.code}>{course.name} ({course.code})</option>
						{/each}
					</Select>
				{/snippet}
			</Field>
			{#each losses as loss (loss)}
				<Alert level="caution">{loss}</Alert>
			{/each}
		</form>
		{#snippet actions()}
			<Button variant="secondary" onclick={() => (changingCourse = false)}>Cancel</Button>
			<Button type="submit" form="course-form" {busy} busyLabel="Saving" disabled={!newCourse}>
				Change course
			</Button>
		{/snippet}
	</Modal>
{/if}

{#if offers('changeNextLesson')}
	<Modal bind:open={changingNext} title="Change next lesson: {row.name}">
		<form id="next-form" method="POST" action="?/changeNextLesson" use:enhance={submitted}>
			<input type="hidden" name="id" value={row.id} />
			<Field
				label="Next lesson"
				hint="{row.teacher
					? `${row.name} and ${row.teacher} see this.`
					: `${row.name} sees this.`} A lesson plan that wasn’t passed stays outstanding."
			>
				{#snippet children(control)}
					<Select {...control} name="plan" bind:value={nextPlan}>
						{#each row.choices as choice (choice.id)}
							<option value={choice.id}>{choice.code} {choice.title}</option>
						{/each}
					</Select>
				{/snippet}
			</Field>
		</form>
		{#snippet actions()}
			<Button variant="secondary" onclick={() => (changingNext = false)}>Cancel</Button>
			<Button type="submit" form="next-form" {busy} busyLabel="Saving" disabled={!nextPlan}>
				Save
			</Button>
		{/snippet}
	</Modal>
{/if}

<Modal bind:open={removing} title="Remove {row.name} from {row.courseName}?" size="sm">
	<form
		id="remove-form"
		method="POST"
		action="?/removeStudent"
		use:enhance={submitted}
		class="flex flex-col gap-6"
	>
		<input type="hidden" name="id" value={row.id} />
		<p>
			Remove is for a request staff are ending: no response, not eligible, a duplicate or mistake,
			or another reason. The reason goes on the card. If the student is giving it up, use Withdraw.
		</p>
		<Field label="Reason" required>
			{#snippet children(control)}
				<Select {...control} name="reason" bind:value={reason}>
					<option value="" disabled>Choose a reason</option>
					{#each removalReasons as choice (choice.name)}
						<option value={choice.name}>{choice.label}</option>
					{/each}
				</Select>
			{/snippet}
		</Field>
	</form>
	{#snippet actions()}
		<Button variant="secondary" onclick={() => (removing = false)}>Cancel</Button>
		<Button
			type="submit"
			form="remove-form"
			variant="danger"
			{busy}
			busyLabel="Removing"
			disabled={!reason}
		>
			Remove
		</Button>
	{/snippet}
</Modal>
