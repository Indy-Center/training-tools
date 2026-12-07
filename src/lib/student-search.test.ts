import { describe, expect, it } from 'vitest';
import { searchStudents } from './student-search';

const STUDENTS = [
	{ name: 'Jo Rivera', cid: '1000100' },
	{ name: 'Ada Byrne', cid: '1000101' },
	{ name: 'Lee Joplin', cid: '1000220' }
];

const names = (query: string) => searchStudents(STUDENTS, query).map((s) => s.name);

describe('searchStudents', () => {
	it('lists everyone, in order, for an empty or blank search', () => {
		expect(names('')).toEqual(['Jo Rivera', 'Ada Byrne', 'Lee Joplin']);
		expect(names('   ')).toEqual(['Jo Rivera', 'Ada Byrne', 'Lee Joplin']);
	});

	it('finds by any part of the name, whatever the case', () => {
		expect(names('jo')).toEqual(['Jo Rivera', 'Lee Joplin']);
		expect(names('BYR')).toEqual(['Ada Byrne']);
		expect(names(' rivera ')).toEqual(['Jo Rivera']);
	});

	it('finds by CID', () => {
		expect(names('1000101')).toEqual(['Ada Byrne']);
		expect(names('10002')).toEqual(['Lee Joplin']);
	});

	it('finds nobody for what matches no one', () => {
		expect(names('Zed')).toEqual([]);
	});
});
