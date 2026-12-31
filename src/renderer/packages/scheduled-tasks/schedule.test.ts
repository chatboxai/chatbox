import { describe, expect, it } from 'vitest'
import {
  claim,
  createChatTask,
  dataSchema,
  deleteTask,
  finish,
  nextOccurrence,
  type ScheduleData,
  saveTask,
  type Task,
} from './schedule'

const online = new Set<string>()
const hour = 3600000
const monday = new Date(2026, 11, 14, 9).getTime()
function setup(patch: Partial<Task> = {}) {
  const task: Task = {
    id: crypto.randomUUID(),
    name: 'Briefing',
    prompt: 'Check news',
    mode: 'chat',
    modelId: 'demo',
    provider: 'custom',
    notify: 'changes',
    web: true,
    minutes: 30,
    paused: false,
    approval: 'always_ask',
    knowledgeBases: [],
    nextAt: monday,
    schedule: { kind: 'hourly', hours: 1 },
    ...patch,
  }
  const data: ScheduleData = { tasks: [task], runs: [] }
  return { task, data }
}

describe('desktop scheduled tasks', () => {
  it('activates a chat task immediately and preserves user edits on repeated calls', () => {
    const { task } = setup({ source: { messageId: 'user1', toolCallId: 'call1' } })
    const data: ScheduleData = { tasks: [], runs: [] }
    const created = createChatTask(data, task, 'chat', monday)
    expect(created.status).toBe('created')
    expect(created.task).toMatchObject({ nextAt: monday + hour, paused: false })
    const retry = { ...task, id: crypto.randomUUID(), source: { messageId: 'user1', toolCallId: 'call2' } }
    expect(createChatTask(data, retry, 'chat', monday).status).toBe('existing')
    saveTask(data, { ...created.task, paused: true, prompt: 'Changed' }, monday)
    const restored = dataSchema.parse(JSON.parse(JSON.stringify(data)))
    const result = createChatTask(restored, { ...task, id: crypto.randomUUID() }, 'chat', monday)
    expect(result.task).toMatchObject({ id: task.id, paused: true, prompt: 'Changed' })
    expect(restored.tasks).toHaveLength(1)
  })
  it('prevents scheduled tasks from creating more tasks while running or waiting', () => {
    const { data } = setup()
    const job = claim(data, monday, online)
    if (!job) throw new Error('missing run')
    job.run.sessionId = 'automatic'
    const { task } = setup({ source: { messageId: 'msg', toolCallId: 'call' } })
    expect(() => createChatTask(data, task, 'automatic', monday)).toThrow()
    finish(data, job.run.id, { status: 'waiting' }, monday)
    expect(() => createChatTask(data, task, 'automatic', monday)).toThrow()
    expect(data.tasks).toHaveLength(1)
    expect(createChatTask(data, task, 'other', monday).status).toBe('created')
  })
  it('schedules every minute, persists the cadence and catches up once after a delay', () => {
    const { data, task } = setup()
    saveTask(data, { ...task, schedule: { kind: 'minutely', minutes: 1 } }, monday)
    expect(task.nextAt).toBe(monday + 60000)
    expect(task.minutes).toBe(30)
    expect(claim(data, monday + 59999, online)).toBeUndefined()
    const restored = dataSchema.parse(JSON.parse(JSON.stringify(data)))
    const job = claim(restored, monday + 185000, online)
    expect(job?.run.due).toBe(monday + 180000)
    expect(job?.task.nextAt).toBe(monday + 240000)
    expect(claim(restored, monday + 240000, online)).toBeUndefined()
  })
  it.each([0, -1, 1.5, 1441])('rejects invalid minute intervals of %s', (minutes) => {
    const { data } = setup({ schedule: { kind: 'minutely', minutes } })
    expect(dataSchema.safeParse(data).success).toBe(false)
  })
  it('catches up only the latest interval without moving the original cadence across restarts', () => {
    const { data, task } = setup({ schedule: { kind: 'hourly', hours: 3 } })
    const now = monday + 241 * hour
    expect(claim(data, now, new Set([task.id]))).toBeUndefined()
    expect(claim(data, now, online)?.run.due).toBe(monday + 240 * hour)
    expect(task.nextAt).toBe(monday + 243 * hour)
    finish(data, data.runs[0].id, { status: 'completed' }, now)
    const restored = dataSchema.parse(JSON.parse(JSON.stringify(data)))
    expect(claim(restored, now, online)).toBeUndefined()
    expect(restored.runs).toHaveLength(1)
    expect(claim(restored, monday + 243 * hour, online)?.run.due).toBe(monday + 243 * hour)
  })
  it('catches up each task independently using its last eligible local date', () => {
    const { data, task } = setup({ schedule: { kind: 'weekly', days: [1, 5], time: '09:00' } })
    const daily = setup({ schedule: { kind: 'weekly', days: [0, 1, 2, 3, 4, 5, 6], time: '09:00' } }).task
    data.tasks.push(daily)
    const now = new Date(2027, 0, 4, 8, 59).getTime()
    for (let i = 0; i < 2; i++) {
      const job = claim(data, now, online)
      if (!job) throw new Error('missing job')
      expect(job.run.due).toBe(new Date(2027, 0, job.task === task ? 1 : 3, 9).getTime())
      expect(job.task.nextAt).toBe(new Date(2027, 0, 4, 9).getTime())
      finish(data, job.run.id, { status: 'completed' }, now)
    }
    expect(claim(data, now, online)).toBeUndefined()
    expect(data.runs).toHaveLength(2)
  })
  it('includes a slot due exactly at wake time', () => {
    const { data, task } = setup({ schedule: { kind: 'weekly', days: [1], time: '09:00' } })
    const now = new Date(2026, 11, 28, 9).getTime()
    expect(claim(data, now, online)?.run.due).toBe(now)
    expect(task.nextAt).toBe(new Date(2027, 0, 4, 9).getTime())
  })
  it('keeps only the 200 most recent completed runs', () => {
    const { data } = setup()
    for (let i = 0; i <= 200; i++) {
      const now = monday + i * hour
      const job = claim(data, now, online)
      if (!job) throw new Error('missing job')
      finish(data, job.run.id, { status: 'completed' }, now)
    }
    expect(data.runs).toHaveLength(200)
  })
  it('does not move the schedule on manual runs or prompt edits', () => {
    const { data, task } = setup()
    expect(claim(data, monday + hour, online, task.id)?.run.manual).toBe(true)
    expect(task.nextAt).toBe(monday)
    finish(data, data.runs[0].id, { status: 'failed' }, monday + hour)
    saveTask(data, { ...task, prompt: 'Changed' }, monday + hour)
    expect(task.nextAt).toBe(monday)
    expect(claim(data, monday + hour, online)?.run.due).toBe(monday + hour)
  })
  it('honors local weekdays, including the same weekday one week later', () => {
    expect(nextOccurrence({ kind: 'weekly', days: [1], time: '09:00' }, monday)).toBe(
      new Date(2026, 11, 21, 9).getTime()
    )
    expect(nextOccurrence({ kind: 'weekly', days: [1, 5], time: '09:01' }, monday)).toBe(monday + 60000)
  })
  it('dispatches one-time tasks exactly once even after a long sleep', () => {
    const { data, task } = setup({ schedule: { kind: 'once', at: monday } })
    expect(claim(data, monday - 1, online)).toBeUndefined()
    expect(claim(data, monday + hour * 1000, online)?.run.due).toBe(monday)
    expect(task.nextAt).toBeNull()
    finish(data, data.runs[0].id, { status: 'interrupted' }, monday + hour * 1000)
    expect(claim(data, monday + hour * 1001, online)).toBeUndefined()
  })
  it('pauses only the affected task for approval and keeps the last changed result', () => {
    const { data, task } = setup({ previousSession: 'prior' })
    const second = setup({ nextAt: monday + hour }).task
    data.tasks.unshift(second)
    expect(claim(data, monday + hour, online)?.task).toBe(task)
    const id = data.runs[0].id
    finish(data, id, { status: 'waiting' }, monday)
    expect(claim(data, monday + hour, online)?.task).toBe(second)
    finish(data, id, { status: 'unchanged' }, monday)
    expect(task.previousSession).toBe('prior')
    expect(finish(data, id, { status: 'failed' }, monday)).toBeUndefined()
  })
  it('defers network work without blocking offline-capable jobs or advancing a paused task', () => {
    const { task, data } = setup()
    const local = setup({ web: false, paused: true }).task
    data.tasks.push(local)
    expect(claim(data, monday, new Set([task.id]))).toBeUndefined()
    local.paused = false
    expect(claim(data, monday, new Set([task.id]))?.task).toBe(local)
    expect(task.nextAt).toBe(monday)
  })
  it('drops the legacy network switch and retains the saved search preference', () => {
    const { task } = setup({ web: false })
    const restored = dataSchema.parse({ tasks: [{ ...task, online: true }], runs: [] })
    expect(restored.tasks[0]).not.toHaveProperty('online')
    expect(restored.tasks[0].web).toBe(false)
  })
  it('rejects invalid schedules before writing', () => {
    const { data, task } = setup()
    expect(() => saveTask(data, { ...task, schedule: { kind: 'weekly', days: [], time: '29:65' } }, monday)).toThrow()
    expect(() => saveTask(data, { ...task, schedule: { kind: 'once', at: monday } }, monday)).toThrow()
    expect(task.nextAt).toBe(monday)
  })
  it('clears the temporary session reference on unchanged runs while preserving prior changed state', () => {
    const { data, task } = setup({ previousSession: 'prior', previousReply: 'prior-reply' })
    const job = claim(data, monday, online)
    if (!job) throw new Error('missing job')
    job.run.sessionId = 'temp-session'
    finish(data, job.run.id, { status: 'unchanged', tokens: 42 }, monday)
    expect(job.run.sessionId).toBeUndefined()
    expect(job.run.replyId).toBeUndefined()
    expect(task.previousSession).toBe('prior')
    expect(task.previousReply).toBe('prior-reply')
  })
  it('allows deleting a task waiting for approval while still blocking deletion during active execution', () => {
    const { data, task } = setup()
    const job = claim(data, monday, online)
    if (!job) throw new Error('missing job')
    expect(deleteTask(data, task.id)).toBe(false)
    finish(data, job.run.id, { status: 'waiting' }, monday)
    expect(deleteTask(data, task.id)).toBe(true)
    expect(data.tasks).toHaveLength(0)
    expect(data.runs).toHaveLength(0)
  })
  it('auto-pauses a recurring task after three consecutive failures and truncates long errors', () => {
    const { data, task } = setup()
    const longError = 'x'.repeat(600)
    for (let i = 0; i < 2; i++) {
      const now = monday + i * hour
      const job = claim(data, now, online)
      if (!job) throw new Error('missing job')
      finish(data, job.run.id, { status: 'failed', error: longError }, now)
      expect(task.paused).toBe(false)
    }
    expect(data.runs[0].error).toHaveLength(500)
    const okTime = monday + 2 * hour
    const okJob = claim(data, okTime, online)
    if (!okJob) throw new Error('missing job')
    finish(data, okJob.run.id, { status: 'completed' }, okTime)
    expect(task.paused).toBe(false)
    for (let i = 3; i < 6; i++) {
      const now = monday + i * hour
      const job = claim(data, now, online)
      if (!job) throw new Error('missing job')
      finish(data, job.run.id, { status: i === 4 ? 'timeout' : 'failed', error: `err-${i}` }, now)
    }
    expect(task.paused).toBe(true)
  })
})
