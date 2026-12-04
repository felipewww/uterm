/**
 * The column types the data-model editor offers, in groups. A column keeps its type as plain text (`varchar(255)`, `decimal(10,2)`), so the
 * model stays readable and exportable; this file only knows how to take that text apart for the pickers and put it back together.
 * Names follow what MySQL, PostgreSQL and SQL Server have in common (and a few that only one of them has); none is checked against a database.
 */
export interface TypeDef {
  id: string
  /** What the parentheses hold: a length (`varchar(255)`), precision and scale (`decimal(10,2)`) or a list of values (`enum('a','b')`). */
  params?: 'length' | 'precision' | 'values'
  /** What a new column of this type starts with inside the parentheses. */
  start?: string
  /** Whole numbers: can be auto increment. */
  integer?: boolean
  /** Numbers: can be unsigned. */
  numeric?: boolean
}
export interface TypeGroup { label: string; types: TypeDef[] }

const int = (id: string): TypeDef => ({ id, integer: true, numeric: true })
export const TYPE_GROUPS: TypeGroup[] = [
  { label: 'Whole numbers', types: [int('tinyint'), int('smallint'), int('mediumint'), int('int'), int('bigint')] },
  { label: 'Decimal numbers', types: [
    { id: 'decimal', params: 'precision', start: '10,2', numeric: true }, { id: 'numeric', params: 'precision', start: '10,2', numeric: true },
    { id: 'float', numeric: true }, { id: 'double', numeric: true }, { id: 'real', numeric: true }, { id: 'money' }
  ] },
  { label: 'Text', types: [
    { id: 'char', params: 'length', start: '1' }, { id: 'varchar', params: 'length', start: '255' },
    { id: 'tinytext' }, { id: 'text' }, { id: 'mediumtext' }, { id: 'longtext' }
  ] },
  { label: 'Binary', types: [
    { id: 'binary', params: 'length', start: '16' }, { id: 'varbinary', params: 'length', start: '255' }, { id: 'blob' }, { id: 'longblob' }, { id: 'bytea' }
  ] },
  { label: 'Date and time', types: [{ id: 'date' }, { id: 'time' }, { id: 'datetime' }, { id: 'timestamp' }, { id: 'timestamptz' }, { id: 'year' }, { id: 'interval' }] },
  { label: 'Other', types: [
    { id: 'boolean' }, { id: 'bit', params: 'length', start: '1' }, { id: 'uuid' }, { id: 'json' }, { id: 'jsonb' },
    { id: 'enum', params: 'values', start: "'a','b'" }, { id: 'set', params: 'values', start: "'a','b'" }, { id: 'xml' }, { id: 'geometry' }, { id: 'point' }
  ] }
]
export const TYPES: TypeDef[] = TYPE_GROUPS.flatMap((g) => g.types)
export const typeDef = (id: string): TypeDef | undefined => TYPES.find((t) => t.id === id.toLowerCase())

/** `decimal(10, 2)` becomes `{ base: 'decimal', params: '10,2' }`; text that is not a known type has `known: false` and is kept as it is. */
export function parseType(text: string): { base: string; params: string; known: boolean } {
  const m = /^\s*([A-Za-z][A-Za-z0-9_ ]*?)\s*(?:\(\s*(.*?)\s*\))?\s*$/.exec(text)
  if (!m) return { base: text.trim(), params: '', known: false }
  const base = m[1]!.toLowerCase()
  const def = typeDef(base)
  return { base, params: (m[2] ?? '').replace(/\s*,\s*/g, ','), known: !!def }
}
export const formatType = (base: string, params: string): string => (params.trim() ? `${base}(${params.trim()})` : base)

const ALIAS: Record<string, string> = { integer: 'int', int4: 'int', int8: 'bigint', int2: 'smallint', bool: 'boolean', 'character varying': 'varchar', character: 'char', 'double precision': 'double' }
const canon = (text: string): string => { const b = parseType(text).base; return ALIAS[b] ?? b }
/**
 * Whether a foreign key column can point at the key it references. The types must be the same (`uuid` to `varchar` is refused); length is free
 * (`varchar(50)` can point at `varchar(255)`), and whole numbers must agree on unsigned. Returns what is wrong, or null when it is fine.
 */
export function keyMismatch(fk: { type: string; unsigned?: boolean }, ref: { type: string; unsigned?: boolean }): string | null {
  const a = canon(fk.type); const b = canon(ref.type)
  if (!a || !b) return null // a column with no type yet is not a mismatch
  if (a !== b) return `${a} cannot point at ${b}`
  if (typeDef(a)?.integer && !!fk.unsigned !== !!ref.unsigned) return `${a} and ${b} must both be unsigned, or neither`
  return null
}
