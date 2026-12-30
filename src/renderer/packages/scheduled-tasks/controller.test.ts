import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { remove, runNow, stop, useSchedules } from './controller'
import { dataSchema, type Run, type Task, taskDefaults } from './schedule'

const mocks = vi.hoisted(() => ({
  executeTask: vi.fn(),
  inspectRun: vi.fn(),
  cleanupSession: vi.fn(async () => {}),
  cancelWaitingSession: vi.fn(async () => {}),
  invoke: vi.fn(async () => undefined),
  toast: vi.fn(),
}))

vi.mock('i18next', () => ({ t: (key: string) => key }))
vi.mock('@/stores/settingsStore', () => ({ settingsStore: { getState: () => ({}), subscribe: () => () => {} } }))
vi.mock('@/stores/toastActions', () => ({ add: mocks.toast }))
vi.mock('./runner', () => ({
  executeTask: mocks.executeTask,
  inspectRun: mocks.inspectRun,
  cleanupSession: mocks.cleanupSession,
  cancelWaitingSession: mocks.cancelWaitingSession,
}))

function makeTask(patch: Partial<Task> = {}): Task {
  return {
    ...taskDefaults('provider', 'model'),
    name: 'Monitor',
    prompt: 'Check status',
    notify: 'changes',
    nextAt: Date.now() + 60000,
    ...patch,
  }
}

async function flush() {
  for (let i = 0; i < 6; i++) await Promise.resolve()
}

describe('scheduled task controller', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubGlobal('navigator', { onLine: true })
    vi.stubGlobal('window', { electronAPI: { invoke: mocks.invoke } })
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('cancels a waiting run from the task list and unlocks future actions', async () => {
    const task = makeTask({ mode: 'work' })
    const waiting: Run = {
      id: crypto.randomUUID(),
      taskId: task.id,
      name: task.name,
      sessionId: 'wait-session',
      replyId: 'wait-reply',
      due: Date.now(),
      started: Date.now(),
      manual: false,
      status: 'waiting',
    }
    useSchedules.setState({ tasks: [task], runs: [waiting], blocked: new Set(), ready: true, failed: false })
    await stop(waiting.id)
    expect(mocks.cancelWaitingSession).toHaveBeenCalledWith('wait-session', 'wait-reply')
    expect(useSchedules.getState().runs[0].status).toBe('canceled')
  })

  it('cancels paused tool calls before deleting a waiting task', async () => {
    const task = makeTask({ mode: 'work' })
    const waiting: Run = {
      id: crypto.randomUUID(),
      taskId: task.id,
      name: task.name,
      sessionId: 'wait-session',
      replyId: 'wait-reply',
      due: Date.now(),
      started: Date.now(),
      manual: false,
      status: 'waiting',
    }
    useSchedules.setState({ tasks: [task], runs: [waiting], blocked: new Set(), ready: true, failed: false })
    await remove(task.id)
    expect(mocks.cancelWaitingSession).toHaveBeenCalledWith('wait-session', 'wait-reply')
    expect(useSchedules.getState().tasks).toHaveLength(0)
  })

  it('deletes the temporary session when a run settles as unchanged', async () => {
    const task = makeTask({ notify: 'changes', previousSession: 'old', previousReply: 'old-reply' })
    useSchedules.setState({ tasks: [task], runs: [], blocked: new Set(), ready: true, failed: false })
    mocks.executeTask.mockImplementationOnce(async (_task, _run, attach) => {
      await attach('temp-session', true)
      return { status: 'unchanged', tokens: 20 }
    })
    runNow(task.id)
    await vi.waitFor(() => expect(useSchedules.getState().runs[0]?.status).toBe('unchanged'))
    await flush()
    expect(mocks.cleanupSession).toHaveBeenCalledWith('temp-session')
    expect(useSchedules.getState().runs[0].sessionId).toBeUndefined()
    expect(mocks.invoke).not.toHaveBeenCalledWith(
      'schedule:notify',
      expect.anything(),
      expect.anything(),
      expect.anything()
    )
  })

  it('keeps and notifies the first report when only changes should trigger notifications', async () => {
    const task = makeTask()
    useSchedules.setState({ tasks: [task], runs: [], blocked: new Set(), ready: true, failed: false })
    mocks.executeTask.mockImplementationOnce(async (_task, _run, attach) => {
      await attach('first-session', false)
      return { status: 'completed', replyId: 'r1', preview: 'First report' }
    })
    runNow(task.id)
    await vi.waitFor(() =>
      expect(mocks.invoke).toHaveBeenCalledWith('schedule:notify', 'Monitor', 'First report', 'first-session')
    )
    expect(mocks.cleanupSession).not.toHaveBeenCalled()
    expect(useSchedules.getState().tasks[0]).toMatchObject({ previousSession: 'first-session', previousReply: 'r1' })
  })

  it.each([true, false])('restores comparison eligibility after waiting for approval (%s)', async (canCompare) => {
    const task = makeTask({ previousSession: 'old', previousReply: 'old-reply' })
    useSchedules.setState({ tasks: [task], runs: [], blocked: new Set(), ready: true, failed: false })
    mocks.executeTask.mockImplementationOnce(async (_task, _run, attach) => {
      await attach('pending', canCompare)
      return { status: 'waiting', replyId: 'r1' }
    })
    runNow(task.id)
    await vi.waitFor(() => expect(useSchedules.getState().runs[0]?.status).toBe('waiting'))
    useSchedules.setState(dataSchema.parse(useSchedules.getState()))
    mocks.inspectRun.mockResolvedValueOnce({ status: 'waiting', replyId: 'r1' })
    runNow(task.id)
    await vi.waitFor(() => expect(mocks.inspectRun).toHaveBeenCalledWith('pending', 'r1', canCompare))
  })

  it('includes reply previews, failure details, and auto-pause notices in notifications', async () => {
    const task = makeTask({ notify: 'always' })
    useSchedules.setState({ tasks: [task], runs: [], blocked: new Set(), ready: true, failed: false })
    mocks.executeTask.mockImplementationOnce(async (_task, _run, attach) => {
      await attach('ok-session')
      return { status: 'completed', replyId: 'r1', preview: 'OpenAI raised new funding.' }
    })
    runNow(task.id)
    await vi.waitFor(() =>
      expect(mocks.invoke).toHaveBeenCalledWith(
        'schedule:notify',
        'Monitor',
        'OpenAI raised new funding.',
        'ok-session'
      )
    )
    for (let i = 0; i < 3; i++) {
      mocks.executeTask.mockRejectedValueOnce(new Error('Rate limit exceeded'))
      runNow(task.id)
      await vi.waitFor(() => expect(useSchedules.getState().runs).toHaveLength(i + 2))
      await vi.waitFor(() => expect(useSchedules.getState().runs[0]?.status).toBe('failed'))
    }
    expect(useSchedules.getState().runs[0].error).toBe('Rate limit exceeded')
    expect(useSchedules.getState().tasks[0].paused).toBe(true)
    expect(mocks.invoke).toHaveBeenCalledWith(
      'schedule:notify',
      'Monitor',
      'Paused after repeated failures: Rate limit exceeded',
      undefined
    )
  })
})
