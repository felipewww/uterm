/**
 * What can be put on a diagram: the catalog the side palette shows, and the colours an element can wear.
 * The icons are drawn here, in one style (24-point grid, line only), so they take whatever colour the element has.
 * A saved diagram stores only the element's id (`ec2`) and colour id; the look comes from this file.
 */

export type Shape = 'pill' | 'box' | 'diamond' | 'note' | 'card' | 'entity'
export interface CatalogItem {
  kind: string
  label: string
  shape: Shape
  /** Line paths on a 24-point grid. Items without one are drawn as their shape alone. */
  icon?: string[]
  color: string
  /** The name a new element starts with (cards start named after what they are). */
  name?: string
  /** For a table: the columns a new one starts with. */
  columns?: { name: string; type: string; key?: 'pk' | 'fk' | null }[]
  /** Words the palette search also matches. */
  words?: string
}
export interface CatalogGroup { id: string; label: string; items: CatalogItem[] }

// ---- drawing helpers
const circle = (x: number, y: number, r: number) => `M${x - r} ${y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`
const box = (x: number, y: number, w: number, h: number, r = 2) =>
  `M${x + r} ${y}h${w - 2 * r}a${r} ${r} 0 0 1 ${r} ${r}v${h - 2 * r}a${r} ${r} 0 0 1 ${-r} ${r}h${-(w - 2 * r)}a${r} ${r} 0 0 1 ${-r} ${-r}v${-(h - 2 * r)}a${r} ${r} 0 0 1 ${r} ${-r}z`
const CYL = ['M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3zM4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6', 'M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3']
const KEY = [circle(8, 15, 4), 'M11 12l9-9M16 7l3 3M14 9l2 2']
const GLOBE = [circle(12, 12, 9), 'M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18']
const CUBE = ['M12 3l8 4.5v9L12 21l-8-4.5v-9zM4 7.5l8 4.5 8-4.5M12 12v9']
const BUCKET = ['M4 8h16l-1.5 11a2 2 0 0 1-2 1.7h-9a2 2 0 0 1-2-1.7z', 'M4 8c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3z']
const QUEUE = ['M3 7h11M3 12h15M3 17h11M16 9l3 3-3 3']
const GATEWAY = ['M4 5v14M20 5v14M4 12h16M15 8l4 4-4 4']
const SERVER = [box(4, 4, 16, 6), box(4, 14, 16, 6), 'M7.5 7h.01M7.5 17h.01']
const MONITOR = [box(3, 4, 18, 12), 'M8 20h8M12 16v4']

export const COLORS = [
  { id: 'gray', label: 'Grey' }, { id: 'blue', label: 'Blue' }, { id: 'teal', label: 'Teal' }, { id: 'green', label: 'Green' },
  { id: 'amber', label: 'Amber' }, { id: 'orange', label: 'Orange' }, { id: 'red', label: 'Red' }, { id: 'pink', label: 'Pink' }, { id: 'purple', label: 'Purple' }
] as const

export const CATALOG: CatalogGroup[] = [
  {
    id: 'workflow', label: 'Workflow', items: [
      { kind: 'terminal', label: 'Start', shape: 'pill', color: 'green', name: 'Start', words: 'begin terminal trigger' },
      { kind: 'terminal', label: 'End', shape: 'pill', color: 'gray', name: 'End', words: 'finish terminal stop' },
      { kind: 'step', label: 'Step', shape: 'box', color: 'gray', words: 'task action process' },
      { kind: 'decision', label: 'Decision', shape: 'diamond', color: 'amber', name: 'Decision?', icon: ['M12 4v6M12 10 6 18M12 10l6 8M8 18H6v-2M16 18h2v-2'], words: 'if condition branch gateway' },
      { kind: 'subprocess', label: 'Subprocess', shape: 'card', color: 'blue', name: 'Subprocess', icon: [box(3, 6, 18, 12), 'M7 6v12M17 6v12'], words: 'call nested' },
      { kind: 'manual', label: 'Manual task', shape: 'card', color: 'purple', name: 'Manual task', icon: [circle(12, 8, 3.5), 'M5 20c0-4 3.1-6.5 7-6.5s7 2.5 7 6.5'], words: 'human person approval' },
      { kind: 'document', label: 'Document', shape: 'card', color: 'gray', name: 'Document', icon: ['M6 3h8l5 5v13H6z', 'M14 3v5h5M9 13h7M9 17h7'], words: 'file report' },
      { kind: 'wait', label: 'Wait', shape: 'card', color: 'amber', name: 'Wait', icon: ['M7 3h10M7 21h10M8 3c0 5 4 5 4 9s-4 4-4 9M16 3c0 5-4 5-4 9s4 4 4 9'], words: 'delay timer hourglass' },
      { kind: 'note', label: 'Note', shape: 'note', color: 'gray', words: 'comment text' }
    ]
  },
  {
    id: 'data', label: 'Data', items: [
      { kind: 'database', label: 'Database', shape: 'card', color: 'teal', name: 'Database', icon: CYL, words: 'db sql store' },
      { kind: 'table', label: 'Table', shape: 'entity', color: 'teal', name: 'table', columns: [{ name: 'id', type: 'uuid', key: 'pk' }, { name: 'name', type: 'varchar' }], icon: [box(3, 4, 18, 16), 'M3 9h18M3 14h18M9 9v11'], words: 'rows columns' },
      { kind: 'cache', label: 'Cache', shape: 'card', color: 'amber', name: 'Cache', icon: ['M13 3 5 13h6l-1 8 8-10h-6z'], words: 'redis memory fast' },
      { kind: 'queue', label: 'Queue', shape: 'card', color: 'orange', name: 'Queue', icon: QUEUE, words: 'messages fifo broker' },
      { kind: 'storage', label: 'Storage', shape: 'card', color: 'blue', name: 'Storage', icon: BUCKET, words: 'files bucket blob' }
    ]
  },
  {
    id: 'general', label: 'General', items: [
      { kind: 'user', label: 'User', shape: 'card', color: 'purple', name: 'User', icon: [circle(12, 8, 3.5), 'M5 20c0-4 3.1-6.5 7-6.5s7 2.5 7 6.5'], words: 'person customer actor' },
      { kind: 'browser', label: 'Browser', shape: 'card', color: 'blue', name: 'Web app', icon: [box(3, 4, 18, 16), 'M3 9h18M6.5 6.5h.01M9 6.5h.01'], words: 'web frontend site' },
      { kind: 'mobile', label: 'Mobile', shape: 'card', color: 'blue', name: 'Mobile app', icon: [box(7, 3, 10, 18), 'M11 18h2'], words: 'phone ios android' },
      { kind: 'server', label: 'Server', shape: 'card', color: 'gray', name: 'Server', icon: SERVER, words: 'host machine backend' },
      { kind: 'api', label: 'API', shape: 'card', color: 'teal', name: 'API', icon: ['M8 7l-5 5 5 5M16 7l5 5-5 5M14 5l-4 14'], words: 'service code endpoint rest' },
      { kind: 'email', label: 'Email', shape: 'card', color: 'pink', name: 'Email', icon: [box(3, 5, 18, 14), 'M3 7l9 7 9-7'], words: 'mail message smtp' },
      { kind: 'schedule', label: 'Schedule', shape: 'card', color: 'amber', name: 'Schedule', icon: [circle(12, 12, 9), 'M12 7v5l3 2'], words: 'cron timer clock' },
      { kind: 'webhook', label: 'Webhook', shape: 'card', color: 'pink', name: 'Webhook', icon: ['M9 15l6-6M8 11l-2 2a3.5 3.5 0 0 0 5 5l2-2M16 13l2-2a3.5 3.5 0 0 0-5-5l-2 2'], words: 'callback link http' },
      { kind: 'internet', label: 'Internet', shape: 'card', color: 'gray', name: 'Internet', icon: GLOBE, words: 'web network world' },
      { kind: 'auth', label: 'Auth', shape: 'card', color: 'green', name: 'Auth', icon: ['M12 3l8 3v6c0 4.5-3.2 8-8 9-4.8-1-8-4.5-8-9V6z', 'M9 12l2 2 4-4'], words: 'security login shield identity' }
    ]
  },
  {
    id: 'aws', label: 'AWS', items: [
      { kind: 'aws-ec2', label: 'EC2', shape: 'card', color: 'orange', name: 'EC2', icon: [box(7, 7, 10, 10), 'M10 3v4M14 3v4M10 17v4M14 17v4M3 10h4M3 14h4M17 10h4M17 14h4'], words: 'aws virtual machine compute instance' },
      { kind: 'aws-lightsail', label: 'Lightsail', shape: 'card', color: 'orange', name: 'Lightsail', icon: ['M12 3v13M12 3 5 14h7M12 6l6 8h-6M4 18h16l-2 3H6z'], words: 'aws simple vps server' },
      { kind: 'aws-lambda', label: 'Lambda', shape: 'card', color: 'orange', name: 'Lambda', icon: ['M6 20l6-11-2.5-5H6M12 9l6 11'], words: 'aws function serverless' },
      { kind: 'aws-apigw', label: 'API Gateway', shape: 'card', color: 'orange', name: 'API Gateway', icon: GATEWAY, words: 'aws rest http endpoint' },
      { kind: 'aws-s3', label: 'S3', shape: 'card', color: 'green', name: 'S3', icon: BUCKET, words: 'aws bucket storage object' },
      { kind: 'aws-sqs', label: 'SQS', shape: 'card', color: 'pink', name: 'SQS', icon: QUEUE, words: 'aws queue messages' },
      { kind: 'aws-sns', label: 'SNS', shape: 'card', color: 'pink', name: 'SNS', icon: ['M6 16v-5a6 6 0 0 1 12 0v5l2 2H4zM10 21h4'], words: 'aws notification topic publish' },
      { kind: 'aws-eventbridge', label: 'EventBridge', shape: 'card', color: 'pink', name: 'EventBridge', icon: ['M3 12h18M9 12l5-6h7M9 12l5 6h7'], words: 'aws events bus rules' },
      { kind: 'aws-dynamodb', label: 'DynamoDB', shape: 'card', color: 'blue', name: 'DynamoDB', icon: [...CYL, 'M8.5 12.5v4'], words: 'aws nosql key value' },
      { kind: 'aws-rds', label: 'RDS', shape: 'card', color: 'blue', name: 'RDS', icon: CYL, words: 'aws relational sql postgres mysql' },
      { kind: 'aws-ecs', label: 'ECS', shape: 'card', color: 'orange', name: 'ECS', icon: [box(3, 13, 7, 7, 1), box(14, 13, 7, 7, 1), box(8.5, 4, 7, 7, 1)], words: 'aws containers docker fargate' },
      { kind: 'aws-stepfunctions', label: 'Step Functions', shape: 'card', color: 'pink', name: 'Step Functions', icon: ['M5 4h6v5H5zM13 15h6v5h-6zM8 9v3h8v3'], words: 'aws workflow state machine' },
      { kind: 'aws-cloudfront', label: 'CloudFront', shape: 'card', color: 'purple', name: 'CloudFront', icon: GLOBE, words: 'aws cdn edge' },
      { kind: 'aws-cognito', label: 'Cognito', shape: 'card', color: 'red', name: 'Cognito', icon: KEY, words: 'aws auth users identity' }
    ]
  },
  {
    id: 'azure', label: 'Azure', items: [
      { kind: 'az-vm', label: 'Virtual Machine', shape: 'card', color: 'blue', name: 'Virtual Machine', icon: MONITOR, words: 'azure compute instance' },
      { kind: 'az-appservice', label: 'App Service', shape: 'card', color: 'blue', name: 'App Service', icon: [box(3, 4, 18, 16), 'M3 9h18', circle(12, 14.5, 3.2)], words: 'azure web app hosting' },
      { kind: 'az-functions', label: 'Functions', shape: 'card', color: 'amber', name: 'Functions', icon: ['M9 4c-3 0-3 2-3 4s0 3-2 4c2 1 2 2 2 4s0 4 3 4M15 4c3 0 3 2 3 4s0 3 2 4c-2 1-2 2-2 4s0 4-3 4', 'M13 8l-3 5h4l-2 5'], words: 'azure function serverless' },
      { kind: 'az-apim', label: 'API Management', shape: 'card', color: 'purple', name: 'API Management', icon: ['M3 8h14M13 4l4 4-4 4M21 16H7M11 12l-4 4 4 4'], words: 'azure gateway apim' },
      { kind: 'az-blob', label: 'Blob Storage', shape: 'card', color: 'teal', name: 'Blob Storage', icon: CUBE, words: 'azure files storage' },
      { kind: 'az-servicebus', label: 'Service Bus', shape: 'card', color: 'pink', name: 'Service Bus', icon: [box(3, 7, 18, 10), 'M7 12h8M13 9.5 15.5 12 13 14.5'], words: 'azure queue topic messages' },
      { kind: 'az-eventgrid', label: 'Event Grid', shape: 'card', color: 'pink', name: 'Event Grid', icon: [circle(6, 6, 2), circle(18, 6, 2), circle(6, 18, 2), circle(18, 18, 2), circle(12, 12, 2), 'M8 6h8M6 8v8M18 8v8M8 18h8'], words: 'azure events' },
      { kind: 'az-cosmos', label: 'Cosmos DB', shape: 'card', color: 'blue', name: 'Cosmos DB', icon: [circle(12, 12, 3.5), 'M3 12c0-3 4-5.5 9-5.5s9 2.5 9 5.5-4 5.5-9 5.5-9-2.5-9-5.5'], words: 'azure nosql database' },
      { kind: 'az-sql', label: 'SQL Database', shape: 'card', color: 'blue', name: 'SQL Database', icon: CYL, words: 'azure relational' },
      { kind: 'az-logicapps', label: 'Logic Apps', shape: 'card', color: 'purple', name: 'Logic Apps', icon: [circle(5, 6, 2), circle(5, 18, 2), circle(19, 12, 2), 'M7 6h4c3 0 3 6 6 6M7 18h4c3 0 3-6 6-6'], words: 'azure workflow automation' },
      { kind: 'az-aks', label: 'AKS', shape: 'card', color: 'teal', name: 'AKS', icon: ['M12 3l7.8 4.5v9L12 21l-7.8-4.5v-9z', circle(12, 12, 2.5), 'M12 9.5V3M12 21v-6.5M9.8 13.2 4.2 16.5M14.2 10.8l5.6-3.3'], words: 'azure kubernetes containers' },
      { kind: 'az-keyvault', label: 'Key Vault', shape: 'card', color: 'red', name: 'Key Vault', icon: KEY, words: 'azure secrets keys' }
    ]
  }
]

const ALL = new Map(CATALOG.flatMap((g) => g.items.map((i) => [i.kind, i] as const)).reverse())
/** The catalog entry for a kind; an id from a newer version falls back to a plain step. */
export const itemOf = (kind: string): CatalogItem => ALL.get(kind) ?? ALL.get('step')!
export const GROUP_OF = new Map(CATALOG.flatMap((g) => g.items.map((i) => [i.kind, g.id] as const)))
