import { describe, expect, it } from 'vitest'
import { rowCap, toCsv, displayUpdate, fromRef, tablesInScope, statementAt, statementRanges, fromTable, isRiskyWrite, isSimpleSelect, previewSql } from '../src/shared/databases'
import { buildUpdate, plain } from '../src/main/databases'
import { schemas } from '../src/shared/ipc'
import { LocalDb, SqliteDbConnections, SqliteDbHistory } from '../src/main/db/sqliteStore'

describe('isRiskyWrite', () => {
  it('flags a DELETE or UPDATE with no WHERE', () => {
    expect(isRiskyWrite('DELETE FROM users')).toBe(true)
    expect(isRiskyWrite('update users set a = 1;')).toBe(true)
    expect(isRiskyWrite('SELECT 1; DELETE FROM t')).toBe(true)
  })
  it('lets the safe ones through', () => {
    expect(isRiskyWrite('DELETE FROM users WHERE id = 1')).toBe(false)
    expect(isRiskyWrite('UPDATE users SET a = 1 WHERE id = 2')).toBe(false)
    expect(isRiskyWrite('SELECT * FROM users')).toBe(false)
    expect(isRiskyWrite("SELECT 'delete from x' AS note")).toBe(false)
    expect(isRiskyWrite('-- delete from x\nSELECT 1')).toBe(false)
  })
})

describe('previewSql', () => {
  it('quotes each server its own way', () => {
    expect(previewSql('postgres', 'public', 'us"ers')).toBe('SELECT * FROM "public"."us""ers" LIMIT 100;')
    expect(previewSql('mysql', 'app', 'users')).toBe('SELECT * FROM `app`.`users` LIMIT 100;')
  })
})

describe('plain', () => {
  it('makes every value showable', () => {
    expect(plain(null)).toBeNull()
    expect(plain(10n)).toBe('10')
    expect(plain(new Date('2026-01-02T03:04:05Z'))).toBe('2026-01-02T03:04:05.000Z')
    expect(plain({ a: 1 })).toBe('{"a":1}')
    expect(plain(Buffer.from([1, 2]))).toBe('\\x0102')
  })
})

describe('connection input', () => {
  const ok = { name: 'Local', driver: 'postgres', host: 'localhost', port: 5432, database: 'app', user: 'me', ssl: false, readOnly: true }
  it('accepts a good one and refuses a bad port or driver', () => {
    expect(schemas.dbConnection.safeParse(ok).success).toBe(true)
    expect(schemas.dbConnection.safeParse({ ...ok, port: 70000 }).success).toBe(false)
    expect(schemas.dbConnection.safeParse({ ...ok, driver: 'oracle' }).success).toBe(false)
  })
})

describe('saved connections', () => {
  it('keep what was typed, and never a password', () => {
    const d = new LocalDb(':memory:'); const s = new SqliteDbConnections(d)
    const id = s.create({ name: 'A', driver: 'mysql', host: 'h', port: 3306, database: 'db', user: 'u', ssl: true, readOnly: true })
    const got = s.get(id, () => true)!
    expect(got).toMatchObject({ name: 'A', driver: 'mysql', ssl: true, readOnly: true, hasPassword: true })
    expect(JSON.stringify(got)).not.toMatch(/password"\s*:\s*"/)
    s.update(id, { name: 'B', driver: 'postgres', host: 'h2', port: 5432, database: '', user: 'u', ssl: false, readOnly: false })
    expect(s.list(() => false)[0]).toMatchObject({ name: 'B', driver: 'postgres', readOnly: false, hasPassword: false })
    s.remove(id); expect(s.list(() => false)).toEqual([])
    d.close()
  })
})

describe('query history', () => {
  it('lists newest first, moves a repeated query up instead of repeating it, and keeps each connection apart', () => {
    const d = new LocalDb(':memory:'); const h = new SqliteDbHistory(d)
    h.add('a', 'SELECT 1', { ms: 3, rows: 1, error: null })
    h.add('a', 'SELECT 2', { ms: 4, rows: 2, error: null })
    h.add('a', 'SELECT 2', { ms: 5, rows: 2, error: null })
    h.add('a', 'bad sql', { ms: null, rows: null, error: 'syntax error' })
    h.add('b', 'SELECT 9', { ms: 1, rows: 1, error: null })
    const a = h.list('a')
    expect(a.map((x) => x.sql)).toEqual(['bad sql', 'SELECT 2', 'SELECT 1'])
    expect(a[0]!.error).toBe('syntax error'); expect(a[1]!.ms).toBe(5)
    expect(h.list('b')).toHaveLength(1)
    h.clear('a'); expect(h.list('a')).toEqual([]); expect(h.list('b')).toHaveLength(1)
    d.close()
  })
  it('ignores empty text and trims to the limit per connection', () => {
    const d = new LocalDb(':memory:'); const h = new SqliteDbHistory(d)
    h.add('a', '   ', { ms: 1, rows: 0, error: null }); expect(h.list('a')).toEqual([])
    for (let i = 0; i < 520; i++) h.add('a', `SELECT ${i}`, { ms: 1, rows: 1, error: null })
    expect(h.list('a', 1000)).toHaveLength(500); expect(h.list('a')[0]!.sql).toBe('SELECT 519')
    d.close()
  })
})

describe('fromTable', () => {
  it('names the table of the first FROM, without schema or quotes', () => {
    expect(fromTable('SELECT * FROM users WHERE id = 1')).toBe('users')
    expect(fromTable('select a\nfrom public.orders o join x on 1=1')).toBe('orders')
    expect(fromTable('SELECT * FROM "my"."Order Items" LIMIT 5')).toBe('Order Items')
    expect(fromTable('SELECT * FROM `shop`.`carts`')).toBe('carts')
    expect(fromTable("SELECT 'from nowhere' -- from x\n, 1 FROM t")).toBe('t')
  })
  it('is null when there is no FROM', () => {
    expect(fromTable('SELECT 1')).toBeNull()
    expect(fromTable('UPDATE t SET a = 1')).toBeNull()
  })
})

describe('editing cells', () => {
  it('knows the schema and the table of a query', () => {
    expect(fromRef('select * from public.users')).toEqual({ schema: 'public', table: 'users' })
    expect(fromRef('select * from "App"."Order Items" o')).toEqual({ schema: 'App', table: 'Order Items' })
    expect(fromRef('select * from users')).toEqual({ schema: null, table: 'users' })
  })
  it('only calls a query editable when its rows are rows of one table', () => {
    expect(isSimpleSelect('SELECT id, name FROM users WHERE active ORDER BY id LIMIT 50;')).toBe(true)
    expect(isSimpleSelect('select * from public.users')).toBe(true)
    for (const q of ['select * from a join b on a.id = b.id', 'select name, count(*) from t group by name', 'select distinct name from t', 'select 1 union select 2', 'select * from (select * from t) x', 'select * from t; select * from u', 'update t set a = 1', 'select 1', 'with x as (select 1) select * from x']) expect(isSimpleSelect(q)).toBe(false)
  })
  it('builds the UPDATE with the values apart from the text', () => {
    const c = { key: { id: 7 }, set: { name: "O'Brien", note: null } }
    expect(buildUpdate('postgres', 'public', 'users', c)).toEqual({ text: 'UPDATE "public"."users" SET "name" = $1, "note" = $2 WHERE "id" = $3', values: ["O'Brien", null, 7] })
    expect(buildUpdate('mysql', 'app', 'users', c)).toEqual({ text: 'UPDATE `app`.`users` SET `name` = ?, `note` = ? WHERE `id` = ?', values: ["O'Brien", null, 7] })
    expect(buildUpdate('postgres', 's', 't"; drop table x; --', { key: { 'i"d': 1 }, set: { a: 'x' } }).text).toBe('UPDATE "s"."t""; drop table x; --" SET "a" = $1 WHERE "i""d" = $2')
  })
  it('shows what will run, quoting the text', () => {
    expect(displayUpdate('postgres', 'public', 'users', { key: { id: 7 }, set: { name: "O'Brien", note: null } })).toBe(`UPDATE "public"."users" SET "name" = 'O''Brien', "note" = NULL WHERE "id" = 7;`)
  })
  it('refuses nonsense changes at the door', () => {
    const ok = { id: '11111111-1111-4111-8111-111111111111', schema: 'public', table: 'users', changes: [{ key: { id: 1 }, set: { name: 'x' } }] }
    expect(schemas.dbRows.safeParse(ok).success).toBe(true)
    expect(schemas.dbRows.safeParse({ ...ok, changes: [] }).success).toBe(false)
    expect(schemas.dbRows.safeParse({ ...ok, changes: [{ key: {}, set: { a: 'x' } }] }).success).toBe(false)
    expect(schemas.dbRows.safeParse({ ...ok, changes: [{ key: { id: 1 }, set: {} }] }).success).toBe(false)
    expect(schemas.dbRows.safeParse({ ...ok, changes: [{ key: { id: 1 }, set: { a: { x: 1 } } }] }).success).toBe(false)
  })
})

describe('the statement under the cursor', () => {
  const sql = "SELECT 1;\n\nSELECT 'a;b' AS x,\n  \"c;d\"\nFROM t; -- done\nUPDATE t SET a = 2 WHERE b = 1"
  it('finds each statement, ignoring a ; inside text and comments', () => {
    expect(statementRanges(sql).map((r) => sql.slice(r.from, r.to))).toEqual(['SELECT 1;', "SELECT 'a;b' AS x,\n  \"c;d\"\nFROM t;", 'UPDATE t SET a = 2 WHERE b = 1'])
  })
  it('picks the one the cursor is in, wherever in it', () => {
    expect(statementAt(sql, 3)!.text).toBe('SELECT 1;')
    expect(statementAt(sql, 9)!.text).toBe('SELECT 1;') // right after the ;
    expect(statementAt(sql, sql.indexOf('"c;d"'))!.text).toContain('FROM t;') // on its second line
    expect(statementAt(sql, sql.length)!.text).toBe('UPDATE t SET a = 2 WHERE b = 1') // the last, with no ;
  })
  it('between two statements, takes the one before', () => {
    expect(statementAt(sql, 10)!.text).toBe('SELECT 1;')
  })
  it('keeps a $$ block and a lone statement whole', () => {
    const f = 'CREATE FUNCTION f() RETURNS int AS $$ BEGIN RETURN 1; END; $$ LANGUAGE plpgsql;\nSELECT f();'
    expect(statementRanges(f)).toHaveLength(2)
    expect(statementAt('  select 1  ', 4)!.text).toBe('select 1')
    expect(statementAt('   ', 1)).toBeNull(); expect(statementAt('-- only a comment', 3)).toBeNull()
  })
})

describe('tables in scope (for completion)', () => {
  const names = { public: { users: ['id', 'name'], orders: ['id', 'user_id', 'total'] }, audit: { users: ['who', 'when'] } }
  it('finds the tables of FROM and JOIN, with their aliases', () => {
    const r = tablesInScope('SELECT * FROM users u JOIN public.orders AS o ON o.user_id = u.id WHERE ', names, 'public')
    expect(r.map((t) => [t.schema, t.table, t.alias])).toEqual([['public', 'users', 'u'], ['public', 'orders', 'o']])
    expect(r[1]!.columns).toEqual(['id', 'user_id', 'total'])
  })
  it('does not take a keyword for an alias', () => {
    expect(tablesInScope('SELECT * FROM users WHERE id = 1', names, 'public')[0]!.alias).toBeNull()
    expect(tablesInScope('select * from users order by id', names, 'public')[0]!.alias).toBeNull()
    expect(tablesInScope('SELECT * FROM users LEFT JOIN orders ON 1 = 1', names, 'public').map((t) => t.alias)).toEqual([null, null])
  })
  it('prefers the default schema, honours a given one, ignores case and quotes', () => {
    expect(tablesInScope('SELECT * FROM users', names, 'audit')[0]!.schema).toBe('audit')
    expect(tablesInScope('SELECT * FROM audit.users', names, 'public')[0]!.columns).toEqual(['who', 'when'])
    expect(tablesInScope('SELECT * FROM "Users"', names, 'public')[0]!.table).toBe('users')
  })
  it('also reads UPDATE and INSERT INTO, and skips a table it does not know', () => {
    expect(tablesInScope('UPDATE users SET name = 1 WHERE ', names, 'public')[0]!.table).toBe('users')
    expect(tablesInScope('INSERT INTO orders (id) VALUES (1)', names, 'public')[0]!.table).toBe('orders')
    expect(tablesInScope('SELECT * FROM ghost', names, 'public')).toEqual([])
  })
})

describe('CSV export', () => {
  it('quotes what needs it and leaves NULL empty', () => {
    expect(toCsv(['id', 'note'], [[1, 'a, b'], [2, 'say "hi"'], [3, null], [4, 'two\nlines'], [5, 'plain']])).toBe('id,note\r\n1,"a, b"\r\n2,"say ""hi"""\r\n3,\r\n4,"two\nlines"\r\n5,plain\r\n')
  })
})

describe('row limit', () => {
  it('is 100 unless the query has its own LIMIT', () => {
    expect(rowCap('SELECT * FROM users')).toBe(100)
    expect(rowCap('select * from users where id in (select id from t limit 5)')).toBe(100)
    expect(rowCap('SELECT * FROM users LIMIT 500')).toBe(1000)
    expect(rowCap('select * from users order by id limit 10 offset 5;')).toBe(1000)
    expect(rowCap("select 'limit' as x from t -- limit")).toBe(100)
  })
})


import { createTableSql, newTableProblem, type NewColumn } from '../src/shared/databases'
describe('create table', () => {
  const col = (o: Partial<NewColumn>): NewColumn => ({ name: 'c', type: 'int', notNull: false, pk: false, auto: false, default: '', ...o })
  const cols = [col({ name: 'id', type: 'integer', pk: true, auto: true }), col({ name: 'email', type: 'varchar(120)', notNull: true }), col({ name: 'created', type: 'timestamp', default: 'CURRENT_TIMESTAMP' })]
  it('writes PostgreSQL and MySQL, with every name quoted', () => {
    expect(createTableSql('postgres', 'sales', 'us"ers', cols)).toBe('CREATE TABLE "sales"."us""ers" (\n  "id" integer GENERATED BY DEFAULT AS IDENTITY NOT NULL,\n  "email" varchar(120) NOT NULL,\n  "created" timestamp DEFAULT CURRENT_TIMESTAMP,\n  PRIMARY KEY ("id")\n);')
    expect(createTableSql('mysql', 'sales', 'us`ers', cols)).toContain('`id` integer AUTO_INCREMENT NOT NULL')
    expect(createTableSql('mysql', 'sales', 'us`ers', cols)).toContain('CREATE TABLE `sales`.`us``ers`')
  })
  it('accepts a sound table', () => { expect(newTableProblem('users', cols)).toBeNull() })
  it('refuses what cannot be written safely', () => {
    expect(newTableProblem('', cols)).toMatch(/name/)
    expect(newTableProblem('t', [])).toMatch(/at least one/)
    expect(newTableProblem('t', [col({ name: 'a' }), col({ name: 'A' })])).toMatch(/Two columns/)
    expect(newTableProblem('t', [col({ type: 'int); DROP TABLE x; --' })])).toMatch(/type/)
    expect(newTableProblem('t', [col({ default: "1); DROP TABLE x" })])).toMatch(/default/)
    expect(newTableProblem('t', [col({ type: 'text', auto: true })])).toMatch(/whole-number/)
    expect(newTableProblem('t', [col({ auto: true, default: '1' })])).toMatch(/no default/)
  })
  it('allows the usual types and defaults', () => {
    for (const t of ['numeric(10,2)', 'varchar(255)', 'text[]', 'timestamptz', "enum('a','b')", 'double precision']) expect(newTableProblem('t', [col({ type: t })])).toBeNull()
    for (const d of ['0', "'x'", "'it''s'", 'NULL', 'true', 'now()', 'gen_random_uuid()', 'CURRENT_TIMESTAMP(3)']) expect(newTableProblem('t', [col({ type: 'text', default: d })])).toBeNull()
  })
})
