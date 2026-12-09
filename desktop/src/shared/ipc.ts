import { z } from 'zod'
import { AGENT_TYPES, VOICE_MODES } from './types'

export const Id = z.string().uuid()
const mode = z.enum(VOICE_MODES as unknown as [string, ...string[]])

const FlowDoc = z.object({
  nodes: z.array(z.object({ fx: z.object({ type: z.enum(['spin', 'bounce', 'pulse', 'shake', 'blink']), seconds: z.number().min(0.2).max(20), every: z.number().min(0).max(120) }).nullable().optional(), id: z.string().min(1).max(64), kind: z.string().regex(/^[a-z0-9-]{1,40}$/), x: z.number().finite(), y: z.number().finite(), label: z.string().max(400), color: z.string().regex(/^[a-z0-9-]{1,16}$/).nullable().optional(),
style: z.object({ fill: z.string().regex(/^#[0-9a-fA-F]{6}$/).nullable().optional(), stroke: z.string().regex(/^#[0-9a-fA-F]{6}$/).nullable().optional(), ink: z.string().regex(/^#[0-9a-fA-F]{6}$/).nullable().optional(), text: z.string().regex(/^#[0-9a-fA-F]{6}$/).nullable().optional(), width: z.number().min(0).max(12).nullable().optional(), line: z.enum(['none', 'solid', 'dashed', 'dotted']).nullable().optional(), fillOpacity: z.number().min(0).max(100).nullable().optional(), strokeOpacity: z.number().min(0).max(100).nullable().optional(), size: z.number().int().min(8).max(48).nullable().optional(), bold: z.boolean().nullable().optional(), italic: z.boolean().nullable().optional() }).optional(),
width: z.number().min(40).max(4000).nullable().optional(), height: z.number().min(24).max(4000).nullable().optional(),
columns: z.array(z.object({ id: z.string().min(1).max(40), name: z.string().max(80), type: z.string().max(40), key: z.enum(['pk', 'fk']).nullable().optional() })).max(200).optional() })).max(2000),
  edges: z.array(z.object({ id: z.string().min(1).max(64), source: z.string().min(1).max(64), target: z.string().min(1).max(64), label: z.string().max(200), shape: z.enum(['step', 'round', 'curve', 'straight']).nullable().optional(), stroke: z.enum(['solid', 'dashed', 'dotted']).optional(), tail: z.enum(['none', 'arrow', 'square', 'circle']).optional(), head: z.enum(['none', 'arrow', 'square', 'circle']).optional(), color: z.string().regex(/^#[0-9a-fA-F]{6}$/).nullable().optional(), flow: z.object({ dir: z.enum(['forward', 'back', 'both']), seconds: z.number().min(0.3).max(60), every: z.number().min(0).max(120), dots: z.number().int().min(1).max(5), color: z.string().regex(/^#[0-9a-fA-F]{6}$/).nullable().optional() }).nullable().optional(), sourceHandle: z.string().max(60).nullable().optional(), targetHandle: z.string().max(60).nullable().optional(), from: z.enum(['1', 'N', '0..1', '0..N']).nullable().optional(), to: z.enum(['1', 'N', '0..1', '0..N']).nullable().optional() })).max(4000),
  lineColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).nullable().optional()
})
const ErCol = z.object({ id: z.string().min(1).max(40), name: z.string().max(80), type: z.string().max(60), pk: z.boolean().optional(), fk: z.boolean().optional(), nn: z.boolean().optional(), unique: z.boolean().optional(), autoIncrement: z.boolean().optional(), unsigned: z.boolean().optional(), default: z.string().max(120).optional(), note: z.string().max(400).optional() })
const ErRef = z.object({ table: z.string().min(1).max(64), column: z.string().max(40).nullable().optional() })
const ErEnd = z.enum(['one', 'many'])
const RefActionSchema = z.enum(['no action', 'restrict', 'cascade', 'set null', 'set default'])
const ErDocSchema = z.object({
  tables: z.array(z.object({ id: z.string().min(1).max(64), name: z.string().max(80), x: z.number().finite(), y: z.number().finite(), w: z.number().finite().min(120).max(1600).optional(), columns: z.array(ErCol).max(200), domain: z.boolean().optional(), seed: z.array(z.record(z.string().max(40), z.string().max(400))).max(500).optional(), note: z.string().max(600).optional() })).max(500),
  relations: z.array(z.object({ id: z.string().min(1).max(64), from: ErRef, to: ErRef, fromEnd: ErEnd, toEnd: ErEnd, onDelete: RefActionSchema.optional(), onUpdate: RefActionSchema.optional() })).max(2000)
})

import { cloudSchemas } from './cloud'
export const schemas = {
  ...cloudSchemas,
  create: z.object({
    agentType: z.enum(AGENT_TYPES as unknown as [string, ...string[]]),
    title: z.string().max(160),
    workingDirectory: z.string().min(1).max(1024),
    configDir: z.string().min(1).max(1024).nullable().optional()
  }),
  importSession: z.object({
    agentType: z.enum(AGENT_TYPES as unknown as [string, ...string[]]),
    nativeSessionId: z.string().regex(/^[0-9A-Za-z-]{8,64}$/),
    workingDirectory: z.string().min(1).max(1024),
    title: z.string().max(160),
    configDir: z.string().min(1).max(1024).nullable().optional()
  }),
  start: z.object({ id: Id, cols: z.number().int().min(2).max(1000), rows: z.number().int().min(2).max(500) }),
  id: z.object({ id: Id }),
  listen: z.object({ id: Id, text: z.string().min(1).max(8000), ref: z.string().min(1).max(64) }),
  rename: z.object({ id: Id, title: z.string().min(1).max(160) }),
  folderCreate: z.object({ name: z.string().min(1).max(80), parentId: Id.nullable().optional(), scope: z.enum(['sessions', 'diagrams']).optional() }),
  folderMove: z.object({ id: Id, parentId: Id.nullable() }),
  folderRename: z.object({ id: Id, name: z.string().min(1).max(80) }),
  moveToFolder: z.object({ id: Id, folderId: Id.nullable() }),
  mute: z.object({ id: Id, muted: z.boolean() }),
  sessionSettings: z.object({
    id: Id,
    patch: z.object({
      voiceProfileId: z.string().max(36).nullable().optional(),
      playbackSpeed: z.number().min(0.5).max(2).nullable().optional(),
      foregroundVoiceMode: mode.nullable().optional(),
      backgroundVoiceMode: mode.nullable().optional(),
      englishCoach: z.boolean().nullable().optional()
    })
  }),
  ptyWrite: z.object({ id: Id, data: z.string().max(200_000) }),
  ptyResize: z.object({ id: Id, cols: z.number().int().min(2).max(1000), rows: z.number().int().min(2).max(500) }),
  send: z.object({ id: Id, text: z.string().min(1).max(20_000), auto: z.boolean(), force: z.boolean().optional() }),
  recording: z.object({ recording: z.boolean() }),
  voicePreview: z.object({ voiceId: z.string().max(36) }),
  voiceCreate: z.object({ name: z.string().min(1).max(80) }),
  voiceDelete: z.object({ voiceId: z.string().max(36) }),
  audioEnded: z.object({ requestId: z.string().max(64) }),
  cloudProvider: z.object({ provider: z.enum(['openai', 'gemini']) }),
  cloudTest: z.object({ provider: z.enum(['openai', 'gemini']), ttsModel: z.string().max(80).optional(), voice: z.string().max(80).optional(), sttModel: z.string().max(80).optional(), style: z.string().max(300).optional(), text: z.string().max(600).optional() }),
  openUrl: z.object({ url: z.string().url().max(4000) }),
  coachImprove: z.object({ text: z.string().min(1).max(6000) }),
  systemSample: z.object({ sessionId: Id.nullable().optional() }),
  commandAdd: z.object({ sessionId: Id, command: z.string().min(1).max(4000), label: z.string().max(80).nullable().optional() }),
  commandOrder: z.object({ sessionId: Id, ids: z.array(Id).max(500) }),
  dockerAction: z.object({ id: z.string().regex(/^[0-9a-f]{12,64}$/), action: z.enum(['start', 'stop']) }),
  dockerIds: z.object({ ids: z.array(z.string().regex(/^[0-9a-f]{12,64}$/)).min(1).max(500) }),
  dockerId: z.object({ id: z.string().regex(/^[0-9a-f]{12,64}$/) }),
  diagramCreate: z.object({ kind: z.enum(['flow', 'er']).optional(), name: z.string().trim().min(1).max(120), folderId: Id.nullable(), parentId: Id.nullable().optional(), parentNodeId: z.string().min(1).max(64).nullable().optional() }),
  diagramSave: z.object({ id: Id, doc: z.union([FlowDoc, ErDocSchema]) }),
  diagramLibSave: z.discriminatedUnion('type', [
    z.object({ id: Id, type: z.literal('element'), name: z.string().trim().min(1).max(60), data: z.object({ icon: z.string().regex(/^[a-z0-9-]{1,40}$/), color: z.string().regex(/^[a-z0-9-]{1,16}$/),
      style: z.object({ fill: z.string().regex(/^#[0-9a-fA-F]{6}$/).nullable().optional(), stroke: z.string().regex(/^#[0-9a-fA-F]{6}$/).nullable().optional(), ink: z.string().regex(/^#[0-9a-fA-F]{6}$/).nullable().optional(), text: z.string().regex(/^#[0-9a-fA-F]{6}$/).nullable().optional(), width: z.number().min(0).max(12).nullable().optional(), line: z.enum(['none', 'solid', 'dashed', 'dotted']).nullable().optional(), fillOpacity: z.number().min(0).max(100).nullable().optional(), strokeOpacity: z.number().min(0).max(100).nullable().optional(), size: z.number().int().min(8).max(48).nullable().optional(), bold: z.boolean().nullable().optional(), italic: z.boolean().nullable().optional() }).optional() }) }),
    z.object({ id: Id, type: z.literal('icon'), name: z.string().trim().min(1).max(60), data: z.object({ svg: z.string().min(20).max(120000).startsWith('<svg') }) })
  ]),
  diagramRename: z.object({ id: Id, name: z.string().trim().min(1).max(120) }),
  diagramFolder: z.object({ id: Id, folderId: Id.nullable() }),
  dbConnection: z.object({
    name: z.string().trim().min(1).max(80), driver: z.enum(['postgres', 'mysql']), host: z.string().trim().min(1).max(255), port: z.number().int().min(1).max(65535),
    database: z.string().trim().max(128), user: z.string().trim().min(1).max(128), ssl: z.boolean(), readOnly: z.boolean(), password: z.string().max(512).optional()
  }),
  dbUpdate: z.object({
    id: Id, name: z.string().trim().min(1).max(80), driver: z.enum(['postgres', 'mysql']), host: z.string().trim().min(1).max(255), port: z.number().int().min(1).max(65535),
    database: z.string().trim().max(128), user: z.string().trim().min(1).max(128), ssl: z.boolean(), readOnly: z.boolean(), password: z.string().max(512).optional()
  }),
  /** A test of what is in the form: with an id (and no new password) it uses the password saved for that connection. */
  dbTest: z.object({
    id: Id.optional(), name: z.string().trim().max(80), driver: z.enum(['postgres', 'mysql']), host: z.string().trim().min(1).max(255), port: z.number().int().min(1).max(65535),
    database: z.string().trim().max(128), user: z.string().trim().min(1).max(128), ssl: z.boolean(), readOnly: z.boolean(), password: z.string().max(512).optional()
  }),
  dbColumns: z.object({ id: Id, schema: z.string().min(1).max(256), table: z.string().min(1).max(256) }),
  dbCreateSchema: z.object({ id: Id, name: z.string().trim().min(1, 'Give it a name.').max(63, 'At most 63 characters.').refine((n) => !/[\u0000-\u001f\u007f]/.test(n), 'No control characters in the name.') }),
  dbDropTables: z.object({ id: Id, schema: z.string().min(1).max(200), tables: z.array(z.string().min(1).max(200)).min(1).max(200), force: z.boolean().optional() }),
  dbDescribe: z.object({ id: Id, schema: z.string().min(1).max(200), table: z.string().min(1).max(200) }),
  dbDdl: z.object({ id: Id, statements: z.array(z.string().min(1).max(20_000)).min(1).max(200), summary: z.string().max(300).optional() }),
  dbToModel: z.object({ id: Id, schema: z.string().min(1).max(200), name: z.string().trim().min(1).max(120).optional(), tables: z.array(z.string().min(1).max(200)).min(1).max(2000).optional(), related: z.boolean().optional() }),
  dbQuery: z.object({ id: Id, sql: z.string().trim().min(1).max(200_000), runId: z.string().min(1).max(64), schema: z.string().min(1).max(200).optional() }),
  dbRows: z.object({
    id: Id, schema: z.string().min(1).max(256), table: z.string().min(1).max(256),
    changes: z.array(z.object({
      key: z.record(z.string().min(1).max(256), z.union([z.string().max(2000), z.number(), z.boolean()])).refine((k) => Object.keys(k).length >= 1 && Object.keys(k).length <= 16),
      set: z.record(z.string().min(1).max(256), z.string().max(100_000).nullable()).refine((k) => Object.keys(k).length >= 1 && Object.keys(k).length <= 100)
    })).min(1).max(500)
  }),
  mcpServer: z.object({
    id: Id.optional(),
    name: z.string().regex(/^[A-Za-z0-9_-]{1,40}$/, 'Use letters, digits, _ and - (up to 40).').refine((n) => n.toLowerCase() !== 'uterm', 'That name is taken by uTerm\'s own server.'),
    enabled: z.boolean(),
    transport: z.literal('http'),
    url: z.string().max(2000).regex(/^https?:\/\/\S+$/i, 'The address must start with http:// or https://.'),
    agents: z.array(z.enum(['claude', 'codex', 'kiro', 'copilot'])).max(4),
    secrets: z.record(z.string().regex(/^[A-Za-z0-9_.-]{1,80}$/), z.string().max(8000)).refine((r) => Object.keys(r).length <= 40).optional()
  }),
  mcpInternal: z.object({ enabled: z.boolean(), allowWrite: z.boolean(), disabledTools: z.array(z.string().max(80)).max(40) }),
  mcpToggle: z.object({ id: Id, enabled: z.boolean() }),
  chatgptSave: z.object({ config: z.object({ enabled: z.boolean(), tunnelId: z.string().trim().max(80), projects: z.array(Id).max(200) }), key: z.string().max(400).optional() }),
  dbCancel: z.object({ runId: z.string().min(1).max(64) }),
  diagramDuplicate: z.object({ id: Id, name: z.string().trim().min(1).max(120) }),
  timeRange: z.object({ from: z.number().int().min(0), to: z.number().int().min(0) }),
  dockerName: z.object({ name: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,254}$/) }),
  dockerLogs: z.object({ stream: z.string().uuid(), name: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,254}$/), since: z.number().int().positive().optional() }),
  dockerLogsStop: z.object({ stream: z.string().uuid() }),
  dockerRemove: z.object({ ids: z.array(z.string().regex(/^[0-9a-f]{12,64}$/)).min(1).max(500), image: z.boolean(), volumes: z.boolean() }),
  commandRun: z.object({ id: Id, run: z.boolean() }),
  sessionIdOnly: z.object({ sessionId: Id }),
  secretSet: z.object({ provider: z.enum(['openai', 'gemini']), key: z.string().min(1).max(500) }),
  chatterboxTest: z.object({ url: z.string().url().max(300) }),
  settingsPatch: z.record(z.string(), z.unknown()),
  text: z.object({ text: z.string().max(100_000) })
}
