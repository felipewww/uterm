import { describe, expect, it } from 'vitest'
import { isRiskyWrite, previewSql } from '../src/shared/databases'
import { plain } from '../src/main/databases'
import { schemas } from '../src/shared/ipc'
import { LocalDb, SqliteDbConnections } from '../src/main/db/sqliteStore'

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
