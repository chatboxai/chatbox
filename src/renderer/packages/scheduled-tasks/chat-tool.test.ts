import { describe, expect, it } from 'vitest'
import { editChatTask, parseTaskInput } from './chat-tool'
import { claim, finish, type ScheduleData, type Task, taskDefaults } from './schedule'

const friday = { name: '融资', prompt: '检查 OpenAI 融资情况', frequency: 'weekly', weekdays: [5] }
describe('scheduled task tool', () => {
  it('defaults to local 09:00 on Friday without granting Work access', () => {
    expect(parseTaskInput(friday)).toMatchObject({
      web: true,
      mode: 'chat',
      schedule: { kind: 'weekly', days: [5], time: '09:00' },
    })
  })
  it('keeps an explicit request to disable search', () => {
    expect(parseTaskInput({ ...friday, webSearch: false })?.web).toBe(false)
  })
  it('normalizes duplicate weekdays and maps ISO Sunday to local Sunday', () => {
    expect(parseTaskInput({ ...friday, weekdays: [7, 7, 1] })?.schedule).toMatchObject({ days: [0, 1] })
  })
  it.each([
    { directory: '/tmp' },
    { approval: 'full_access' },
    { time: '24:00' },
    { weekdays: [] },
    { weekdays: [0] },
    { frequency: 'once', date: '2026-02-30' },
  ])('rejects invalid or privileged input %o', (patch) => {
    expect(parseTaskInput({ ...friday, ...patch })).toBeUndefined()
  })
})

describe('chat edits', () => {
  const now = new Date(2026, 11, 21, 11, 30).getTime()
  function setup() {
    const task: Task = {
      ...taskDefaults('custom', 'demo'),
      name: '查询 Anthropic 股价',
      prompt: '查股价',
      web: false,
      approval: 'smart',
      notify: 'changes',
      minutes: 45,
      directory: '/tmp/project',
      mode: 'work',
      knowledgeBases: [{ id: 1, name: 'kb' }],
      schedule: { kind: 'weekly', days: [1, 2, 3, 4, 5, 6, 0], time: '13:00' },
      nextAt: new Date(2026, 11, 21, 13).getTime(),
    }
    const data: ScheduleData = { tasks: [task], runs: [] }
    return { task, data }
  }
  it('changes 13:00 to 12:20 without creating a second task or losing state', () => {
    const { task, data } = setup()
    const job = claim(data, now, new Set(), task.id)
    if (!job) throw new Error('no job')
    job.run.sessionId = 'previous'
    finish(data, job.run.id, { status: 'completed', replyId: 'reply' }, now)
    const old = structuredClone(task)
    const updated = editChatTask(data, task, { time: '12:20' }, now)
    expect(updated).toEqual({
      ...old,
      schedule: { ...old.schedule, time: '12:20' },
      nextAt: new Date(2026, 11, 21, 12, 20).getTime(),
    })
    expect(data.tasks).toEqual([updated])
    expect(data.runs).toEqual([job.run])
    expect(updated?.previousSession).toBe('previous')
  })
  it('switches between minute and hour intervals without changing the run limit', () => {
    const { task, data } = setup()
    expect(editChatTask(data, task, { minutes: 90 }, now)).toMatchObject({
      minutes: 45,
      schedule: { kind: 'minutely', minutes: 90 },
      nextAt: now + 90 * 60000,
    })
    expect(editChatTask(data, task, { name: 'Updated' }, now + 1)?.nextAt).toBe(now + 90 * 60000)
    expect(editChatTask(data, task, { time: '12:00' }, now)).toBeUndefined()
    expect(editChatTask(data, task, { hours: 1, minutes: 5 }, now)).toBeUndefined()
    expect(editChatTask(data, task, { hours: 2 }, now)?.schedule).toEqual({ kind: 'hourly', hours: 2 })
  })
  it('retains the paused state and rejects invalid patches without side effects', () => {
    const { task, data } = setup()
    task.paused = true
    const old = structuredClone(task)
    for (const patch of [
      {},
      { time: '24:00' },
      { directory: '/tmp' },
      { workMode: true },
      { approval: 'smart' },
      { frequency: 'weekly', weekdays: [9] },
      { date: '2026-02-30' },
    ]) {
      expect(editChatTask(data, task, patch, now)).toBeUndefined()
      expect(task).toEqual(old)
    }
    expect(editChatTask(data, task, { frequency: 'weekly', weekdays: [5] }, now)).toMatchObject({
      paused: true,
      schedule: { days: [5], time: '13:00' },
    })
  })
})
