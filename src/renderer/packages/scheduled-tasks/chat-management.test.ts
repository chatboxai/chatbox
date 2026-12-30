import { createMessage, type Message } from '@shared/types'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildScheduledTaskTools } from './chat-tool'
import { useSchedules } from './controller'
import { type Task, taskDefaults } from './schedule'

vi.mock('@/stores/settingsStore', () => ({ settingsStore: {} }))
vi.mock('@/stores/toastActions', () => ({ add: vi.fn() }))
const confirmWork = vi.hoisted(() => vi.fn(async () => false))
const confirmWorkTask = vi.hoisted(() => vi.fn(async () => false))
vi.mock('./confirm-task', () => ({
  confirmTaskDeletion: vi.fn(async () => false),
  confirmWorkPrompt: confirmWork,
  confirmWorkTask,
}))

function task(time: string): Task {
  return {
    ...taskDefaults('provider', 'model'),
    name: '查询 Anthropic 股价',
    prompt: '检查最新股价',
    schedule: { kind: 'weekly', days: [1, 2, 3, 4, 5, 6, 0], time },
    nextAt: Date.now() + 60000,
  }
}
function result(toolName: string, value: unknown) {
  const message = createMessage('assistant')
  message.contentParts = [
    { type: 'tool-call', toolName, state: 'result', toolCallId: crypto.randomUUID(), result: value },
  ]
  return message
}
function tools(...messages: Message[]) {
  return buildScheduledTaskTools({
    provider: 'provider',
    modelId: 'model',
    sessionId: 'session',
    messageId: crypto.randomUUID(),
    messages,
  })
}
const options = () => ({ toolCallId: crypto.randomUUID(), messages: [], context: {} })
const original = task('13:00')
const other = task('14:00')
const created = result('create_scheduled_task', { status: 'created', taskId: original.id })

describe('local task conversations', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubGlobal('navigator', { onLine: true })
    vi.stubGlobal('window', { electronAPI: { invoke: vi.fn(async () => undefined) } })
    useSchedules.setState({ tasks: [original, other], runs: [], ready: true, failed: false })
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('creates, lists and updates a minute interval', async () => {
    const api = tools()
    const request = { name: 'Monitor', prompt: 'Check status', frequency: 'minutely', minutes: 5 }
    const schedule = { frequency: 'minutely', minutes: 5 }
    expect(await api.create_scheduled_task.execute?.(request, options())).toMatchObject({ status: 'created', schedule })
    const taskId = useSchedules.getState().tasks[0].id
    expect(await api.list_scheduled_tasks.execute?.({}, options())).toMatchObject({
      tasks: expect.arrayContaining([expect.objectContaining({ taskId, schedule })]),
    })
    expect(await api.update_scheduled_task.execute?.({ taskId, minutes: 1 }, options())).toMatchObject({
      status: 'updated',
      schedule: { frequency: 'minutely', minutes: 1 },
    })
  })

  it('rejects accidental creation on follow-up while allowing an explicit additional schedule', async () => {
    const api = tools(created, createMessage('user', '修改时间为每天中午12:20执行'))
    const request = { name: original.name, prompt: original.prompt, frequency: 'daily', time: '12:20' }
    expect(await api.create_scheduled_task.execute?.(request, options())).toMatchObject({
      error: expect.stringContaining('update_scheduled_task'),
    })
    expect(useSchedules.getState().tasks).toHaveLength(2)
    const extra = tools(created, createMessage('user', '再建一条同名任务'))
    expect(await extra.create_scheduled_task.execute?.({ ...request, additional: true }, options())).toMatchObject({
      status: 'created',
    })
    expect(useSchedules.getState().tasks).toHaveLength(3)
  })

  it('retains the ID from a previously created task and never chooses by name', async () => {
    const api = tools(created, createMessage('user', '修改时间为每天中午12:20执行'))
    expect(await api.update_scheduled_task.execute?.({ taskId: 'current', time: '12:20' }, options())).toMatchObject({
      status: 'updated',
      taskId: original.id,
    })
    expect(useSchedules.getState().tasks.map((t) => t.schedule)).toMatchObject([{ time: '12:20' }, { time: '14:00' }])
  })

  it('requires confirmation before creating a Work mode task from chat', async () => {
    const api = tools()
    const request = {
      name: 'Daily review',
      prompt: 'Review repo changes',
      frequency: 'daily',
      time: '09:00',
      workMode: true,
    }
    expect(await api.create_scheduled_task.execute?.(request, options())).toEqual({ status: 'canceled' })
    expect(useSchedules.getState().tasks).toHaveLength(2)
    expect(await api.create_scheduled_task.execute?.(request, options())).toEqual({ status: 'canceled' })
    expect(confirmWorkTask).toHaveBeenCalledTimes(1)
    confirmWorkTask.mockResolvedValueOnce(true)
    const next = tools()
    expect(await next.create_scheduled_task.execute?.(request, options())).toMatchObject({
      status: 'created',
      workMode: true,
    })
    expect(useSchedules.getState().tasks).toHaveLength(3)
  })

  it('requires a specific ID after listing several candidates and excludes private fields', async () => {
    const api = tools()
    const listing = await api.list_scheduled_tasks.execute?.({}, options())
    expect(listing).toEqual({
      tasks: [expect.objectContaining({ taskId: original.id }), expect.objectContaining({ taskId: other.id })],
    })
    expect(JSON.stringify(listing)).not.toContain(original.prompt)
    const followup = tools(created, result('list_scheduled_tasks', listing))
    for (const taskId of ['current', crypto.randomUUID(), original.name]) {
      expect(await followup.pause_scheduled_task.execute?.({ taskId, paused: true }, options())).toMatchObject({
        error: expect.any(String),
      })
    }
    expect(await followup.pause_scheduled_task.execute?.({ taskId: other.id, paused: true }, options())).toMatchObject({
      status: 'paused',
    })
    expect(useSchedules.getState().tasks.map((t) => t.paused)).toEqual([false, true])
  })
  it('does not fall back to another task when the referenced task has disappeared', async () => {
    useSchedules.setState({ tasks: [other] })
    const api = tools(created)
    expect(await api.update_scheduled_task.execute?.({ taskId: 'current', time: '12:20' }, options())).toMatchObject({
      error: expect.any(String),
    })
    expect(useSchedules.getState().tasks).toEqual([other])
  })
  it('requires consent for new Work instructions and leaves a time-only edit immediate', async () => {
    const work = { ...original, mode: 'work' as const, directory: '/project', approval: 'smart' as const }
    useSchedules.setState({ tasks: [work] })
    const api = tools(created)
    const update = (patch: Record<string, unknown>) =>
      api.update_scheduled_task.execute?.({ taskId: 'current', ...patch }, options())
    expect(await update({ time: '12:20', prompt: work.prompt })).toMatchObject({ status: 'updated' })
    expect(confirmWork).not.toHaveBeenCalled()
    expect(await update({ prompt: 'new instructions' })).toMatchObject({ status: 'canceled' })
    expect(useSchedules.getState().tasks[0].prompt).toBe(original.prompt)
    expect(await update({ prompt: 'retry' })).toMatchObject({ status: 'canceled' })
    expect(confirmWork).toHaveBeenCalledTimes(1)
    confirmWork.mockResolvedValueOnce(true)
    const next = tools(created)
    expect(
      await next.update_scheduled_task.execute?.({ taskId: 'current', prompt: 'approved' }, options())
    ).toMatchObject({ status: 'updated' })
    expect(useSchedules.getState().tasks[0]).toMatchObject({
      prompt: 'approved',
      directory: '/project',
      approval: 'smart',
    })
  })

  it('rejects an approval if the target directory changed during review', async () => {
    const work = { ...original, mode: 'work' as const, directory: '/one' }
    useSchedules.setState({ tasks: [work] })
    confirmWork.mockImplementationOnce(() => {
      useSchedules.setState({ tasks: [{ ...work, directory: '/two' }] })
      return Promise.resolve(true)
    })
    const api = tools(created)
    expect(await api.update_scheduled_task.execute?.({ taskId: 'current', prompt: 'new' }, options())).toMatchObject({
      error: expect.any(String),
    })
    expect(useSchedules.getState().tasks[0]).toMatchObject({ prompt: original.prompt, directory: '/two' })
  })

  it('does not allow a scheduled run to access or modify other tasks', async () => {
    useSchedules.setState({
      runs: [
        {
          id: crypto.randomUUID(),
          sessionId: 'session',
          name: other.name,
          taskId: other.id,
          status: 'running',
          started: Date.now(),
          due: Date.now(),
          manual: false,
        },
      ],
    })
    const api = tools(created)
    expect(await api.list_scheduled_tasks.execute?.({}, options())).toMatchObject({ error: expect.any(String) })
    expect(await api.pause_scheduled_task.execute?.({ taskId: 'current', paused: true }, options())).toMatchObject({
      error: expect.any(String),
    })
    expect(useSchedules.getState().tasks[0].paused).toBe(false)
  })
})
