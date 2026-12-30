import { z } from 'zod'

const timestamp = z.number().int().nonnegative().max(8640000000000000)
const clockTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/)
export const MAX_INTERVAL_MINUTES = 24 * 60
export const scheduleSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('once'), at: timestamp }),
  z.object({ kind: z.literal('minutely'), minutes: z.number().int().min(1).max(MAX_INTERVAL_MINUTES) }),
  z.object({ kind: z.literal('hourly'), hours: z.number().int().min(1).max(24) }),
  z.object({ kind: z.literal('weekly'), days: z.array(z.number().int().min(0).max(6)).min(1), time: clockTime }),
])
const taskSchema = z.object({
  id: z.string().uuid(),
  name: z.string().trim().min(1).max(120),
  prompt: z.string().trim().min(1).max(32000),
  mode: z.enum(['chat', 'work']),
  provider: z.string().min(1),
  modelId: z.string().min(1),
  directory: z.string().optional(),
  approval: z.enum(['always_ask', 'smart']),
  web: z.boolean(),
  knowledgeBases: z.array(z.object({ id: z.number(), name: z.string() })),
  notify: z.enum(['always', 'changes', 'never']),
  minutes: z.number().int().min(1).max(180),
  schedule: scheduleSchema,
  paused: z.boolean(),
  nextAt: timestamp.nullable(),
  source: z.object({ messageId: z.string().min(1), toolCallId: z.string().min(1) }).optional(),
  previousSession: z.string().optional(),
  previousReply: z.string().optional(),
})
const runSchema = z.object({
  id: z.string().uuid(),
  taskId: z.string(),
  name: z.string(),
  sessionId: z.string().optional(),
  canCompare: z.boolean().optional(),
  due: timestamp,
  started: timestamp,
  finished: timestamp.optional(),
  manual: z.boolean(),
  status: z.enum(['running', 'waiting', 'completed', 'unchanged', 'failed', 'canceled', 'interrupted', 'timeout']),
  replyId: z.string().optional(),
  tokens: z.number().optional(),
  error: z.string().max(500).optional(),
})
export const dataSchema = z.object({ tasks: z.array(taskSchema), runs: z.array(runSchema) })
export type Task = z.infer<typeof taskSchema>
export type Schedule = Task['schedule']
export type Run = z.infer<typeof runSchema>
export type ScheduleData = z.infer<typeof dataSchema>
export type Outcome = Pick<Run, 'status' | 'error' | 'tokens' | 'replyId'>

const MAX_CONSECUTIVE_FAILURES = 3

export function truncateError(message: string | undefined): string | undefined {
  const normalized = message?.replace(/\s+/g, ' ').trim()
  if (!normalized) return undefined
  return normalized.length > 500 ? `${normalized.slice(0, 499)}…` : normalized
}

export function taskDefaults(provider: string, modelId: string): Task {
  return {
    id: crypto.randomUUID(),
    name: '',
    prompt: '',
    mode: 'chat',
    provider,
    modelId,
    web: true,
    approval: 'always_ask',
    knowledgeBases: [],
    notify: 'always',
    minutes: 30,
    schedule: { kind: 'weekly', days: [1, 2, 3, 4, 5, 6, 0], time: '09:00' },
    paused: false,
    nextAt: null,
  }
}

function intervalMs(rule: Extract<Schedule, { kind: 'minutely' | 'hourly' }>) {
  return rule.kind === 'minutely' ? rule.minutes * 60000 : rule.hours * 3600000
}

export function nextOccurrence(rule: Schedule, after: number): number | null {
  if (rule.kind === 'once') return rule.at > after ? rule.at : null
  if (rule.kind === 'weekly') return weeklyOccurrence(rule, after, 'next')
  return after + intervalMs(rule)
}

function weeklyOccurrence(rule: Extract<Schedule, { kind: 'weekly' }>, at: number, direction: 'next' | 'latest') {
  const [hour, minute] = rule.time.split(':').map(Number)
  const anchor = new Date(at)
  const step = direction === 'next' ? 1 : -1
  for (let offset = 0; offset <= 7; offset++) {
    const date = new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate() + offset * step, hour, minute)
    if (!rule.days.includes(date.getDay())) continue
    if (direction === 'next' ? date.getTime() > at : date.getTime() <= at) return date.getTime()
  }
  throw new Error('Invalid schedule')
}

function latestDue(rule: Schedule, firstDue: number, now: number) {
  if (rule.kind === 'once') return firstDue
  if (rule.kind === 'weekly') return Math.max(firstDue, weeklyOccurrence(rule, now, 'latest'))
  const interval = intervalMs(rule)
  return firstDue + Math.floor((now - firstDue) / interval) * interval
}

export function saveTask(data: ScheduleData, task: Task, now: number) {
  const parsed = taskSchema.parse(task)
  const old = data.tasks.find((item) => item.id === task.id)
  if (!old || JSON.stringify(old.schedule) !== JSON.stringify(parsed.schedule)) {
    parsed.nextAt = nextOccurrence(parsed.schedule, now)
    if (parsed.nextAt === null) throw new Error('Invalid schedule')
  } else {
    parsed.nextAt = old.nextAt
  }
  const retainResult =
    old &&
    old.prompt === parsed.prompt &&
    old.provider === parsed.provider &&
    old.modelId === parsed.modelId &&
    old.mode === parsed.mode &&
    old.directory === parsed.directory
  parsed.previousSession = retainResult ? old.previousSession : undefined
  parsed.previousReply = retainResult ? old.previousReply : undefined
  if (old) Object.assign(old, parsed)
  else data.tasks.unshift(parsed)
  return parsed
}

export function assertInteractive(data: ScheduleData, sessionId: string) {
  if (data.runs.some((run) => run.sessionId === sessionId && isActive(run))) {
    throw new Error('Scheduled runs cannot manage tasks')
  }
}

export function setTaskPaused(task: Task, paused: boolean, now: number) {
  if (task.paused === paused) return
  task.paused = paused
  if (!paused && task.schedule.kind !== 'once' && task.nextAt !== null && task.nextAt < now)
    task.nextAt = nextOccurrence(task.schedule, now)
}

export function deleteTask(data: ScheduleData, id: string) {
  if (data.runs.some((run) => run.taskId === id && run.status === 'running')) return false
  data.tasks = data.tasks.filter((task) => task.id !== id)
  data.runs = data.runs.filter((run) => run.taskId !== id)
  return true
}

export function createChatTask(data: ScheduleData, task: Task, sessionId: string, now: number) {
  assertInteractive(data, sessionId)
  const source = task.source
  if (!source) throw new Error('Missing task source')
  const existing = data.tasks.find(
    (item) =>
      item.source?.messageId === source.messageId &&
      (item.source.toolCallId === source.toolCallId ||
        (item.prompt === task.prompt && JSON.stringify(item.schedule) === JSON.stringify(task.schedule)))
  )
  if (existing) return { status: 'existing' as const, task: existing }
  return { status: 'created' as const, task: saveTask(data, task, now) }
}

export function isActive(run: Run) {
  return run.status === 'running' || run.status === 'waiting'
}

export function claim(data: ScheduleData, now: number, blocked: ReadonlySet<string>, manualId?: string) {
  if (data.runs.some((run) => run.status === 'running')) return
  const task = data.tasks
    .filter(
      (task) =>
        !blocked.has(task.id) &&
        !data.runs.some((run) => run.taskId === task.id && isActive(run)) &&
        (manualId ? task.id === manualId : !task.paused && task.nextAt !== null && task.nextAt <= now)
    )
    .sort((a, b) => (a.nextAt ?? 0) - (b.nextAt ?? 0))[0]
  if (!task) return
  const due = manualId || task.nextAt === null ? now : latestDue(task.schedule, task.nextAt, now)
  const run: Run = {
    id: crypto.randomUUID(),
    taskId: task.id,
    name: task.name,
    status: 'running',
    due,
    started: now,
    manual: Boolean(manualId),
  }
  if (!manualId) task.nextAt = nextOccurrence(task.schedule, due)
  data.runs.unshift(run)
  data.runs = data.runs.filter((item, i) => i < 200 || isActive(item))
  return { task, run }
}

export function finish(data: ScheduleData, runId: string, outcome: Outcome, now: number) {
  const run = data.runs.find((item) => item.id === runId)
  if (!run || !isActive(run)) return
  const task = data.tasks.find((item) => item.id === run.taskId)
  const error = truncateError(outcome.error)
  run.status = outcome.status
  if (error !== undefined) run.error = error
  if (outcome.tokens !== undefined) run.tokens = outcome.tokens
  if (outcome.replyId !== undefined) run.replyId = outcome.replyId
  if (run.status === 'unchanged') {
    run.sessionId = undefined
    run.replyId = undefined
  }
  if (!isActive(run)) run.finished = now
  if (task && run.status === 'completed') {
    task.previousSession = run.sessionId
    task.previousReply = run.replyId
  }
  if (task && !task.paused && task.nextAt !== null && (run.status === 'failed' || run.status === 'timeout')) {
    const settled = data.runs.filter((item) => item.taskId === run.taskId && !isActive(item))
    if (
      settled.length >= MAX_CONSECUTIVE_FAILURES &&
      settled.slice(0, MAX_CONSECUTIVE_FAILURES).every((item) => item.status === 'failed' || item.status === 'timeout')
    ) {
      task.paused = true
    }
  }
  return run
}
