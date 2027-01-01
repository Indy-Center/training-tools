import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';

/**
 * A migration that drops something is applied here to the schema before it,
 * with rows in the table, because that is what production has.
 */

const MIGRATIONS = join(process.cwd(), 'drizzle', 'migrations');
const files = readdirSync(MIGRATIONS)
	.filter((name) => name.endsWith('.sql'))
	.sort();

function apply(sqlite: DatabaseSync, names: readonly string[]) {
	for (const name of names) {
		sqlite.exec(
			readFileSync(join(MIGRATIONS, name), 'utf8').replaceAll('--> statement-breakpoint', '')
		);
	}
}

/** A database with every migration before `prefix` applied, and the file that is `prefix`. */
function before(prefix: string) {
	const index = files.findIndex((name) => name.startsWith(prefix));
	if (index === -1) throw new Error(`no migration ${prefix}`);
	const sqlite = new DatabaseSync(':memory:');
	apply(sqlite, files.slice(0, index));
	return { sqlite, migration: files[index] };
}

const columns = (sqlite: DatabaseSync, table: string) =>
	sqlite
		.prepare(`SELECT name FROM pragma_table_info('${table}')`)
		.all()
		.map((row) => row.name);

describe('0030: teachers.initials goes', () => {
	it('drops the column and its unique index, and keeps every teacher', () => {
		const { sqlite, migration } = before('0030_');
		// Made up, beside the teachers an earlier migration seeds: one with a
		// pair, one with none.
		sqlite.exec(
			`INSERT INTO teachers (cid, roles, status, initials, student_slots)
			 VALUES ('1000001', '["MTR"]', 'active', 'ZZ', 3), ('1000002', '["INS"]', 'loa', NULL, NULL)`
		);
		const count = () => sqlite.prepare('SELECT count(*) AS n FROM teachers').get()!.n;
		const rows = count();
		expect(columns(sqlite, 'teachers')).toContain('initials');

		apply(sqlite, [migration]);

		expect(columns(sqlite, 'teachers')).not.toContain('initials');
		expect(
			sqlite.prepare(`SELECT name FROM sqlite_master WHERE name = 'teachers_initials_unique'`).all()
		).toEqual([]);
		expect(count()).toBe(rows);
		expect(
			sqlite
				.prepare(`SELECT cid, status, student_slots FROM teachers WHERE cid LIKE '10000%'`)
				.all()
				.map((row) => ({ ...row }))
		).toEqual([
			{ cid: '1000001', status: 'active', student_slots: 3 },
			{ cid: '1000002', status: 'loa', student_slots: null }
		]);
	});

	it('drops nothing else', () => {
		const { sqlite, migration } = before('0030_');
		const others = columns(sqlite, 'teachers').filter((name) => name !== 'initials');
		const indexes = () =>
			sqlite
				.prepare(`SELECT name FROM sqlite_master WHERE type = 'index' ORDER BY name`)
				.all()
				.map((row) => row.name);
		const kept = indexes().filter((name) => name !== 'teachers_initials_unique');

		apply(sqlite, [migration]);

		expect(columns(sqlite, 'teachers')).toEqual(others);
		expect(indexes()).toEqual(kept);
	});
});

describe('0031: the teachers Discord columns go', () => {
	const GONE = ['discord_role_id', 'discord_channel_id'];

	it('drops both columns and keeps every teacher', () => {
		const { sqlite, migration } = before('0031_');
		sqlite.exec(
			`INSERT INTO teachers (cid, roles, status, discord_role_id, discord_channel_id, student_slots)
			 VALUES ('1000001', '["MTR"]', 'active', '111', '222', 3), ('1000002', '["INS"]', 'loa', NULL, NULL, NULL)`
		);
		const count = () => sqlite.prepare('SELECT count(*) AS n FROM teachers').get()!.n;
		const rows = count();
		expect(columns(sqlite, 'teachers')).toEqual(expect.arrayContaining(GONE));

		apply(sqlite, [migration]);

		for (const name of GONE) expect(columns(sqlite, 'teachers')).not.toContain(name);
		expect(count()).toBe(rows);
		expect(
			sqlite
				.prepare(`SELECT cid, status, student_slots FROM teachers WHERE cid LIKE '10000%'`)
				.all()
				.map((row) => ({ ...row }))
		).toEqual([
			{ cid: '1000001', status: 'active', student_slots: 3 },
			{ cid: '1000002', status: 'loa', student_slots: null }
		]);
	});

	it('drops nothing else', () => {
		const { sqlite, migration } = before('0031_');
		const others = columns(sqlite, 'teachers').filter((name) => !GONE.includes(String(name)));
		const indexes = () =>
			sqlite
				.prepare(`SELECT name FROM sqlite_master WHERE type = 'index' ORDER BY name`)
				.all()
				.map((row) => row.name);
		const kept = indexes();

		apply(sqlite, [migration]);

		expect(columns(sqlite, 'teachers')).toEqual(others);
		expect(indexes()).toEqual(kept);
	});
});

describe('0052: enrollments holds the CID behind the teacher and the examiner', () => {
	const ADDED = ['teacher_cid', 're_instructor_cid'];
	/** Every table's columns in full (`pragma_table_info`), and every index. */
	const schema = (sqlite: DatabaseSync) =>
		sqlite
			.prepare(`SELECT type, name FROM sqlite_master ORDER BY type, name`)
			.all()
			.map(({ type, name }) => ({
				type,
				name,
				columns:
					type === 'table'
						? sqlite
								.prepare(`SELECT * FROM pragma_table_info('${name}')`)
								.all()
								.map((row) => ({ ...row }))
						: []
			}));

	it('adds two nullable text columns and nothing else', () => {
		const { sqlite, migration } = before('0052_');
		const was = schema(sqlite);

		apply(sqlite, [migration]);

		const now = schema(sqlite);
		const added = now
			.find((entry) => entry.name === 'enrollments')!
			.columns.filter((column) => ADDED.includes(String(column.name)));
		expect(
			added.map(({ name, type, notnull, dflt_value, pk }) => ({
				name,
				type,
				notnull,
				dflt_value,
				pk
			}))
		).toEqual([
			{ name: 'teacher_cid', type: 'TEXT', notnull: 0, dflt_value: null, pk: 0 },
			{ name: 're_instructor_cid', type: 'TEXT', notnull: 0, dflt_value: null, pk: 0 }
		]);
		expect(
			now.map((entry) =>
				entry.name === 'enrollments'
					? {
							...entry,
							columns: entry.columns.filter((column) => !ADDED.includes(String(column.name)))
						}
					: entry
			)
		).toEqual(was);
	});

	it('fills nothing: a request open before it keeps its names and holds no CID', () => {
		const { sqlite, migration } = before('0052_');
		sqlite.exec(
			`INSERT INTO enrollments (id, cid, course, status, submitted_name, teacher, re_instructor)
			 VALUES ('req-1', '1000100', 'S-GC', 'rating-exam', 'Jo Rivera', 'QX', 'QZ')`
		);

		apply(sqlite, [migration]);

		expect({
			...sqlite
				.prepare('SELECT teacher, re_instructor, teacher_cid, re_instructor_cid FROM enrollments')
				.get()
		}).toEqual({ teacher: 'QX', re_instructor: 'QZ', teacher_cid: null, re_instructor_cid: null });
	});
});

describe('0032: roster_members.discord_id goes', () => {
	/** Two made-up members, one with an account and one without. */
	function withMembers() {
		const { sqlite, migration } = before('0032_');
		sqlite.exec(
			`INSERT INTO roster_members
			   (cid, first_name, last_name, rating, rating_short, membership, facility, discord_id, email, data)
			 VALUES
			   ('1000001', 'Jo', 'Rivera', 3, 'S2', 'home', 'ZID', '111', 'jo@example.com', '{"discord_id":"111"}'),
			   ('1000002', 'Ana', 'Lind', 5, 'C1', 'visit', 'ZID', NULL, NULL, '{}')`
		);
		return { sqlite, migration };
	}

	const members = (sqlite: DatabaseSync) =>
		sqlite
			.prepare('SELECT * FROM roster_members ORDER BY cid')
			.all()
			.map((row) => ({ ...row }) as Record<string, unknown>);

	it('drops the column, and keeps every member and everything else about them', () => {
		const { sqlite, migration } = withMembers();
		const expected = members(sqlite).map(({ discord_id, ...rest }) => rest);
		expect(expected).toHaveLength(2);

		apply(sqlite, [migration]);

		expect(members(sqlite)).toEqual(expected);
	});

	it('drops nothing else', () => {
		const { sqlite, migration } = withMembers();
		/** Every table's columns, and every index. */
		const schema = () =>
			sqlite
				.prepare(`SELECT type, name FROM sqlite_master ORDER BY type, name`)
				.all()
				.map(({ type, name }) => ({
					type,
					name,
					columns: type === 'table' ? columns(sqlite, String(name)) : []
				}));
		const expected = schema().map((entry) =>
			entry.type === 'table' && entry.name === 'roster_members'
				? { ...entry, columns: entry.columns.filter((name) => name !== 'discord_id') }
				: entry
		);

		apply(sqlite, [migration]);

		expect(schema()).toEqual(expected);
	});
});
