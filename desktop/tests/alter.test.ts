import { describe, expect, it } from 'vitest'
import { alterProblem, alterSteps, type EditColumn } from '../src/shared/alter'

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
