import { describe, expect, it } from 'vitest'
import { alterProblem, alterSteps, fkProblem, type EditColumn, type EditFk } from '../src/shared/alter'

const c = (name: string, o: Partial<EditColumn> = {}): EditColumn => ({ orig: name, name, type: 'integer', notNull: false, pk: false, auto: false, default: '', ...o })
const base = [c('id', { pk: true, notNull: true, auto: true }), c('email', { type: 'varchar(120)', notNull: true }), c('note', { type: 'text' })]
const run = (d: 'postgres' | 'mysql', edited: EditColumn[], name = 't', pkName: string | null = 't_pkey') => alterSteps(d, 's', 't', name, base, edited, pkName).map((x) => x.sql)

describe('alterSteps', () => {
  it('nothing changed, nothing to run', () => { expect(run('postgres', base.map((x) => ({ ...x })))).toEqual([]) })
  it('adds, drops and renames (PostgreSQL)', () => {
    const e = [base[0]!, { ...base[1]!, name: 'mail' }, { ...base[2]!, dropped: true }, { name: 'age', type: 'int', notNull: false, pk: false, auto: false, default: '0' }]
    expect(run('postgres', e)).toEqual(['ALTER TABLE "s"."t" DROP COLUMN "note";', 'ALTER TABLE "s"."t" RENAME COLUMN "email" TO "mail";', 'ALTER TABLE "s"."t" ADD COLUMN "age" int DEFAULT 0;'])
  })
  it('changes type, null, default and identity (PostgreSQL)', () => {
    const e = [{ ...base[0]!, auto: false }, { ...base[1]!, type: 'text', notNull: false, default: "'x'" }, base[2]!]
    expect(run('postgres', e)).toEqual([
      'ALTER TABLE "s"."t" ALTER COLUMN "id" DROP IDENTITY IF EXISTS;',
      'ALTER TABLE "s"."t" ALTER COLUMN "email" TYPE text USING "email"::text;', 'ALTER TABLE "s"."t" ALTER COLUMN "email" DROP NOT NULL;', `ALTER TABLE "s"."t" ALTER COLUMN "email" SET DEFAULT 'x';`
    ])
  })
  it('one CHANGE COLUMN per column on MySQL, with the whole definition', () => {
    const e = [base[0]!, { ...base[1]!, name: 'mail', type: 'varchar(200)' }, base[2]!]
    expect(run('mysql', e)).toEqual(['ALTER TABLE `s`.`t` CHANGE COLUMN `email` `mail` varchar(200) NOT NULL;'])
  })
  it('moves the primary key: drops the old one by its name, adds the new', () => {
    const e = [{ ...base[0]!, pk: false }, { ...base[1]!, pk: true }, base[2]!]
    expect(run('postgres', e)).toEqual(['ALTER TABLE "s"."t" DROP CONSTRAINT "t_pkey";', 'ALTER TABLE "s"."t" ADD PRIMARY KEY ("email");'])
    const my = run('mysql', e)
    expect(my[0]).toBe('ALTER TABLE `s`.`t` CHANGE COLUMN `id` `id` integer NOT NULL;') // the counter stops first, or MySQL refuses
    expect(my[1]).toBe('ALTER TABLE `s`.`t` DROP PRIMARY KEY;')
  })
  it('renames the table last, and flags what loses data', () => {
    const steps = alterSteps('postgres', 's', 't', 'u', base, [base[0]!, base[1]!, { ...base[2]!, dropped: true }], 't_pkey')
    expect(steps.map((x) => x.sql)).toEqual(['ALTER TABLE "s"."t" DROP COLUMN "note";', 'ALTER TABLE "s"."t" RENAME TO "u";'])
    expect(steps[0]!.risky).toBe(true); expect(steps[1]!.risky).toBe(false)
    expect(alterSteps('mysql', 's', 't', 'u', base, base.map((x) => ({ ...x })), null).map((x) => x.sql)).toEqual(['RENAME TABLE `s`.`t` TO `s`.`u`;'])
  })
  it('quotes every name', () => {
    const e = [base[0]!, base[1]!, base[2]!, { name: 'a"b', type: 'int', notNull: false, pk: false, auto: false, default: '' }]
    expect(run('postgres', e)).toEqual(['ALTER TABLE "s"."t" ADD COLUMN "a""b" int;'])
  })
})

describe('alterProblem', () => {
  it('accepts an untouched table, even with a default only the database could write', () => {
    expect(alterProblem(base, base, 't')).toBeNull()
    const odd = [c('x', { type: 'text', default: "'a'::text" })]
    expect(alterProblem(odd, odd.map((x) => ({ ...x, name: 'y' })), 't')).toBeNull() // renamed only: its default is not looked at
  })
  it('checks what was typed', () => {
    expect(alterProblem(base, [...base, { name: 'z', type: 'int); DROP TABLE t; --', notNull: false, pk: false, auto: false, default: '' }], 't')).toMatch(/type/)
    expect(alterProblem(base, [base[0]!, { ...base[1]!, default: '1); DROP' }], 't')).toMatch(/default/)
    expect(alterProblem(base, [{ ...base[0]!, name: 'EMAIL' }, base[1]!], 't')).toMatch(/Two columns/)
    expect(alterProblem(base, base.map((x) => ({ ...x, dropped: true })), 't')).toMatch(/at least one/)
    expect(alterProblem(base, base, ' ')).toMatch(/name/)
  })
})

describe('foreign keys', () => {
  const fk = (o: Partial<EditFk> = {}): EditFk => ({ orig: 'fk_u', name: 'fk_u', pairs: [{ col: 'email', ref: 'email' }], refSchema: 'app', refTable: 'users', onDelete: 'NO ACTION', onUpdate: 'NO ACTION', ...o })
  const steps = (d: 'postgres' | 'mysql', orig: EditFk[], edited: EditFk[]) => alterSteps(d, 's', 't', 't', base, base.map((x) => ({ ...x })), 't_pkey', orig, edited).map((x) => x.sql)
  it('nothing to run when nothing changed', () => { expect(steps('postgres', [fk()], [fk()])).toEqual([]) })
  it('adds one, with its actions', () => {
    const f: EditFk = { name: 'fk_new', pairs: [{ col: 'id', ref: 'user_id' }, { col: 'email', ref: 'mail' }], refSchema: 'app', refTable: 'users', onDelete: 'CASCADE', onUpdate: 'SET NULL' }
    expect(steps('postgres', [], [f])).toEqual(['ALTER TABLE "s"."t" ADD CONSTRAINT "fk_new" FOREIGN KEY ("id", "email") REFERENCES "app"."users" ("user_id", "mail") ON DELETE CASCADE ON UPDATE SET NULL;'])
  })
  it('drops one by the right word on each server', () => {
    expect(steps('postgres', [fk()], [fk({ dropped: true })])).toEqual(['ALTER TABLE "s"."t" DROP CONSTRAINT "fk_u";'])
    expect(steps('mysql', [fk()], [fk({ dropped: true })])).toEqual(['ALTER TABLE `s`.`t` DROP FOREIGN KEY `fk_u`;'])
  })
  it('a changed one is dropped and made again', () => {
    expect(steps('mysql', [fk()], [fk({ onDelete: 'CASCADE' })])).toEqual(['ALTER TABLE `s`.`t` DROP FOREIGN KEY `fk_u`;', 'ALTER TABLE `s`.`t` ADD CONSTRAINT `fk_u` FOREIGN KEY (`email`) REFERENCES `app`.`users` (`email`) ON DELETE CASCADE ON UPDATE NO ACTION;'])
  })
  it('checks what was typed, and a key on a column being dropped', () => {
    const cols = ['id', 'email']
    expect(fkProblem([], [{ name: '', pairs: [], refSchema: '', refTable: '', onDelete: 'NO ACTION', onUpdate: 'NO ACTION' }], cols)).toMatch(/name/)
    expect(fkProblem([], [fk({ orig: undefined, name: 'a b' })], cols)).toMatch(/not usable/)
    expect(fkProblem([], [fk({ orig: undefined, pairs: [] })], cols)).toMatch(/at least one/)
    expect(fkProblem([], [fk({ orig: undefined, pairs: [{ col: 'nope', ref: 'x' }] })], cols)).toMatch(/no column/)
    expect(fkProblem([], [fk({ orig: undefined, refTable: '' })], cols)).toMatch(/choose the table/)
    expect(fkProblem([fk()], [fk()], cols, new Map([['id', 'id']]))).toMatch(/being dropped/)
    expect(fkProblem([fk()], [fk()], cols, new Map([['email', 'mail']]))).toBeNull()
  })
})
