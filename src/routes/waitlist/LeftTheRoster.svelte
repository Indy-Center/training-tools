<script lang="ts">
	import { enhance } from '$app/forms';
	import {
		Badge,
		Button,
		Member,
		Table,
		Th,
		Time,
		confirmAction
	} from '@indy-center/centerline-svelte';
	import { STATUS_COLORS, STATUS_LABELS } from '$lib/enrollment-status';
	import type { LeftRosterRow } from '$lib/waitlist';
	import { posting } from './posting';

	/**
	 * The sheet's **Left the roster** group: every request a roster removal took
	 * off and can still restore, soonest `restore_by` first (the load's order).
	 * Restore now puts it back at once; Close for good ends the window. The table
	 * scrolls in its own region on a narrow screen. Not drawn when nobody is in a
	 * window. See decisions/0037-roster-removal-and-restore.md
	 */
	let {
		rows,
		busy = $bindable(false)
	}: {
		rows: LeftRosterRow[];
		/** Shared with every other form on the sheet. */
		busy?: boolean;
	} = $props();

	const setBusy = (on: boolean) => (busy = on);

	function href(row: LeftRosterRow) {
		return row.issueKey
			? `/students/${row.cid}/enrollments/${row.issueKey}`
			: `/students/${row.cid}`;
	}
</script>

{#if rows.length > 0}
	<Table class="relative mt-6">
		{#snippet caption()}Left the roster: {rows.length}{/snippet}
		<thead>
			<tr>
				<Th scope="col">Student</Th>
				<Th scope="col">Course</Th>
				<Th scope="col">Left from</Th>
				<Th scope="col">Teacher</Th>
				<Th scope="col">Left home</Th>
				<Th scope="col">Restore by</Th>
				<td></td>
			</tr>
		</thead>
		<tbody>
			{#each rows as row (row.id)}
				<tr>
					<Th scope="row">
						<Member name={row.name} href={href(row)} />
						<div class="mt-0.5 font-mono text-xs font-normal text-muted-foreground">{row.cid}</div>
					</Th>
					<td>
						{row.courseName}
						<span class="ml-1 font-mono text-xs text-muted-foreground">{row.course}</span>
					</td>
					<td class="whitespace-nowrap">
						<Badge size="sm" pill variant={STATUS_COLORS[row.from]}>{STATUS_LABELS[row.from]}</Badge
						>
					</td>
					<td>{row.teacher ?? '–'}</td>
					<td class="whitespace-nowrap"><Time value={row.leftHomeOn} show="date" /></td>
					<td class="whitespace-nowrap"><Time value={row.restoreBy} show="date" /></td>
					<td>
						<div class="flex flex-wrap items-center gap-2">
							<form
								method="POST"
								action="?/restoreNow"
								use:enhance={posting(setBusy, {
									ask: () =>
										confirmAction({
											title: `Restore ${row.name} to ${STATUS_LABELS[row.from] ?? row.from} now?`,
											message: '',
											confirmLabel: 'Restore now'
										})
								})}
							>
								<input type="hidden" name="id" value={row.id} />
								<Button type="submit" size="sm" disabled={busy} class="whitespace-nowrap"
									>Restore now<span class="sr-only">, {row.name}</span></Button
								>
							</form>
							<form
								method="POST"
								action="?/closeForGood"
								use:enhance={posting(setBusy, {
									ask: () =>
										confirmAction({
											title: `Close ${row.name}'s ${row.courseName} request for good?`,
											message: 'They would enroll again at the back.',
											confirmLabel: 'Close for good',
											danger: true
										})
								})}
							>
								<input type="hidden" name="id" value={row.id} />
								<Button
									type="submit"
									size="sm"
									variant="secondary"
									disabled={busy}
									class="whitespace-nowrap"
									>Close for good<span class="sr-only">, {row.name}</span></Button
								>
							</form>
						</div>
					</td>
				</tr>
			{/each}
		</tbody>
	</Table>
{/if}
