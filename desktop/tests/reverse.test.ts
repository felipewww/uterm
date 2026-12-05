import { describe, expect, it } from 'vitest'
import { relationKind } from '../src/shared/diagrams'
import { schemaToModel, type RevColumn } from '../src/shared/reverse'

const c = (name: string, o: Partial<RevColumn> = {}): RevColumn => ({ name, type: 'int', nullable: true, pk: false, unique: false, auto: false, default: null, ...o })

describe('schemaToModel', () => {
  const tables = [
    { name: 'orders', columns: [c('id', { pk: true, nullable: false, auto: true }), c('user_id', { nullable: false }), c('note', { type: 'text', default: "'x'" })] },
    { name: 'users', columns: [c('id', { pk: true, nullable: false }), c('email', { type: 'varchar(120)', nullable: false, unique: true })] },
    { name: 'profiles', columns: [c('id', { pk: true, nullable: false }), c('user_id', { unique: true })] },
    { name: 'lonely', columns: [c('id', { pk: true, nullable: false })] }
  ]
  const fks = [
    { constraint: 'fk_o', table: 'orders', column: 'user_id', refTable: 'users', refColumn: 'id' },
    { constraint: 'fk_p', table: 'profiles', column: 'user_id', refTable: 'users', refColumn: 'id' }
  ]
  const doc = schemaToModel(tables, fks)
  const col = (t: string, n: string) => doc.tables.find((x) => x.name === t)!.columns.find((x) => x.name === n)!
  it('keeps the columns with their keys, nullability and defaults', () => {
    expect(col('orders', 'id')).toMatchObject({ pk: true, nn: true, autoIncrement: true })
    expect(col('orders', 'user_id')).toMatchObject({ nn: true, fk: true })
    expect(col('orders', 'note')).toMatchObject({ type: 'text', default: "'x'" })
    expect(col('users', 'email')).toMatchObject({ unique: true, nn: true, type: 'varchar(120)' })
  })
  it('makes one relation per foreign key, parent to child; 1:1 when the child column is unique', () => {
    expect(doc.relations).toHaveLength(2)
    const idOf = (n: string) => doc.tables.find((t) => t.name === n)!.id
    const o = doc.relations.find((r) => r.to.table === idOf('orders'))!
    expect(o.from).toEqual({ table: idOf('users'), column: col('users', 'id').id })
    expect(o.to.column).toBe(col('orders', 'user_id').id)
    const p = doc.relations.find((r) => r.to.table === idOf('profiles'))!
    expect(relationKind(o)).toBe('1:N'); expect(relationKind(p)).toBe('1:1')
  })
  it('puts related tables together and does not overlap them', () => {
    const names = doc.tables.map((t) => t.name)
    expect(names.indexOf('lonely')).toBe(names.length - 1)
    const pos = new Set(doc.tables.map((t) => `${t.x},${t.y}`)); expect(pos.size).toBe(doc.tables.length)
  })
  it('one relation for a composite key, and ignores keys to tables that are not in the model', () => {
    const d = schemaToModel([{ name: 'a', columns: [c('x'), c('y')] }, { name: 'b', columns: [c('x'), c('y')] }], [
      { constraint: 'k', table: 'a', column: 'x', refTable: 'b', refColumn: 'x' }, { constraint: 'k', table: 'a', column: 'y', refTable: 'b', refColumn: 'y' },
      { constraint: 'z', table: 'a', column: 'x', refTable: 'elsewhere', refColumn: 'id' }
    ])
    expect(d.relations).toHaveLength(1)
  })
})

import { pickTables } from '../src/shared/reverse'
describe('pickTables', () => {
  const t = (name: string) => ({ name, columns: [c('id', { pk: true })] })
  const tables = [t('a'), t('b'), t('c'), t('d')]
  const fks = [{ constraint: 'x', table: 'b', column: 'id', refTable: 'a', refColumn: 'id' }, { constraint: 'y', table: 'c', column: 'id', refTable: 'b', refColumn: 'id' }]
  it('keeps only what was picked', () => { expect(pickTables(tables, fks, ['a', 'd'], false).tables.map((x) => x.name)).toEqual(['a', 'd']) })
  it('brings the neighbours, one step only', () => {
    const r = pickTables(tables, fks, ['b'], true)
    expect(r.tables.map((x) => x.name)).toEqual(['a', 'b', 'c']); expect(r.added.sort()).toEqual(['a', 'c'])
    expect(pickTables(tables, fks, ['a'], true).tables.map((x) => x.name)).toEqual(['a', 'b']) // not c: two steps away
  })
  it('everything when nothing was narrowed, and ignores names that do not exist', () => {
    expect(pickTables(tables, fks, undefined, true).tables).toHaveLength(4)
    expect(pickTables(tables, fks, ['zzz', 'd'], false).tables.map((x) => x.name)).toEqual(['d'])
  })
})

import { schemas } from '../src/shared/ipc'
describe('dbCreateSchema input', () => {
  const id = '11111111-1111-4111-8111-111111111111'
  it('takes a plain name, trims it, and refuses an empty or control-character one', () => {
    expect(schemas.dbCreateSchema.parse({ id, name: '  sales  ' }).name).toBe('sales')
    expect(schemas.dbCreateSchema.safeParse({ id, name: '   ' }).success).toBe(false)
    expect(schemas.dbCreateSchema.safeParse({ id, name: 'a\u0000b' }).success).toBe(false)
    expect(schemas.dbCreateSchema.safeParse({ id, name: 'x'.repeat(64) }).success).toBe(false)
  })
})

describe('dbDropTables input', () => {
  const id = '11111111-1111-4111-8111-111111111111'
  it('needs a schema and at least one table', () => {
    expect(schemas.dbDropTables.safeParse({ id, schema: 'app', tables: ['a', 'b'] }).success).toBe(true)
    expect(schemas.dbDropTables.safeParse({ id, schema: 'app', tables: [] }).success).toBe(false)
    expect(schemas.dbDropTables.safeParse({ id, schema: '', tables: ['a'] }).success).toBe(false)
    expect(schemas.dbDropTables.safeParse({ id, schema: 'app', tables: Array(201).fill('t') }).success).toBe(false)
  })
})
