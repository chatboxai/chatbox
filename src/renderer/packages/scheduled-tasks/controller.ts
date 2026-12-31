import { t } from 'i18next'
import { create } from 'zustand'
import { settingsStore } from '@/stores/settingsStore'
import { add as toast } from '@/stores/toastActions'
import { needsNetwork } from './network'
import type { RunOutcome } from './runner'
import {
  assertInteractive,
  claim,
  createChatTask,
  dataSchema,
  deleteTask,
  finish,
  type Run,
  type ScheduleData,
  saveTask,
  setTaskPaused,
  type Task,
  truncateError,
} from './schedule'

type State = ScheduleData & { ready: boolean; failed: boolean; blocked: ReadonlySet<string> }
export const useSchedules = create<State>(() => ({
  tasks: [],
  runs: [],
  blocked: new Set<string>(),
  ready: false,
  failed: false,
}))
let initialized = false
let draining = false
let active: { id: string; controller: AbortController } | undefined
let writes = Promise.resolve()
const invoke = (channel: string, ...args: unknown[]): Promise<unknown> =>
  window.electronAPI.invoke(`schedule:${channel}`, ...args)

function networkBlockedTasks(tasks: Task[]) {
  const blocked = new Set<string>()
  if (!navigator.onLine) {
    const settings = settingsStore.getState()
    for (const task of tasks) {
      if (needsNetwork(task, settings)) blocked.add(task.id)
    }
  }
  return blocked
}

function arm() {
  const { tasks, runs } = useSchedules.getState()
  const blocked = networkBlockedTasks(tasks)
  if (blocked.size || useSchedules.getState().blocked.size) useSchedules.setState({ blocked })
  const now = Date.now()
  const waiting = runs.filter((r) => r.status === 'waiting')
  const running = runs.some((r) => r.status === 'running')
  const pending = tasks.filter((task) => !task.paused && task.nextAt !== null)
  const times = pending
    .filter(
      (task) =>
        (!blocked.has(task.id) || (task.nextAt !== null && task.nextAt > now)) &&
        !waiting.some((r) => r.taskId === task.id)
    )
    .map((task) => task.nextAt ?? Infinity)
  if (waiting.length) times.push(Date.now() + 10000)
  const next = running ? null : Math.min(...times)
  return invoke(
    'arm',
    Boolean(running || waiting.length || pending.length),
    next !== null && Number.isFinite(next) ? next - Date.now() : null,
    running
  )
}

function fail() {
  if (!useSchedules.getState().failed) toast(t('Could not access scheduled tasks. Restart Chatbox to retry.'))
  useSchedules.setState({ failed: true })
}

function update<T>(apply: (draft: ScheduleData) => T) {
  const pending = writes.then(async () => {
    const { tasks, runs, failed, ready } = useSchedules.getState()
    if (!ready || failed) throw new Error('Schedule unavailable')
    const draft = structuredClone({ tasks, runs })
    const result = apply(draft)
    try {
      await invoke('save', draft)
      useSchedules.setState(draft)
      await arm()
    } catch (error) {
      fail()
      throw error
    }
    return result
  })
  writes = pending.then(
    () => undefined,
    () => undefined
  )
  return pending
}

export function save(task: Task) {
  return update((data) => saveTask(data, task, Date.now()))
}

export function saveFromChat(task: Task, sessionId: string, signal?: AbortSignal) {
  return update((data) => {
    signal?.throwIfAborted()
    return createChatTask(data, task, sessionId, Date.now())
  })
}

export function chatTasks(sessionId: string) {
  const state = useSchedules.getState()
  if (!state.ready || state.failed) throw new Error('Schedule unavailable')
  assertInteractive(state, sessionId)
  return state.tasks
}

export function modifyFromChat<T>(
  sessionId: string,
  id: string,
  signal: AbortSignal | undefined,
  apply: (data: ScheduleData, task: Task) => T
) {
  return update((data) => {
    signal?.throwIfAborted()
    assertInteractive(data, sessionId)
    const task = data.tasks.find((item) => item.id === id)
    if (!task) throw new Error('Task not found')
    return apply(data, task)
  })
}

export function pause(id: string) {
  return update((data) => {
    const task = data.tasks.find((item) => item.id === id)
    if (task) setTaskPaused(task, !task.paused, Date.now())
  }).catch(fail)
}

async function cancelWaitingRunSession(run: Run) {
  if (!run.sessionId) return
  const { cancelWaitingSession } = await import('./runner')
  await cancelWaitingSession(run.sessionId, run.replyId).catch(() => undefined)
}

export async function remove(id: string) {
  const waitingRuns = useSchedules.getState().runs.filter((run) => run.taskId === id && run.status === 'waiting')
  for (const run of waitingRuns) await cancelWaitingRunSession(run)
  return update((data) => deleteTask(data, id)).catch(fail)
}

export async function stop(id: string) {
  if (active?.id === id) {
    active.controller.abort('canceled')
    return
  }
  const waiting = useSchedules.getState().runs.find((run) => run.id === id && run.status === 'waiting')
  if (!waiting) return
  await cancelWaitingRunSession(waiting)
  await update((data) => finish(data, id, { status: 'canceled' }, Date.now())).catch(fail)
}

export function statusText(status: Run['status']) {
  return {
    running: t('Running'),
    waiting: t('Waiting for approval'),
    completed: t('Completed'),
    unchanged: t('No changes'),
    canceled: t('Canceled'),
    failed: t('Failed'),
    timeout: t('Timed out'),
    interrupted: t('Interrupted'),
  }[status]
}

function errorMessage(error: unknown) {
  return truncateError(error instanceof Error ? error.message : typeof error === 'string' ? error : undefined)
}

function notificationBody(outcome: RunOutcome, autoPaused: boolean) {
  if (autoPaused) {
    const base = String(t('Paused after repeated failures'))
    return outcome.error ? `${base}: ${outcome.error}` : base
  }
  if (outcome.status === 'completed' && outcome.preview) return outcome.preview
  if (outcome.error) return `${statusText(outcome.status)}: ${outcome.error}`
  return statusText(outcome.status)
}

async function settle(task: Task, run: Run, outcome: RunOutcome) {
  let sessionToClean: string | undefined
  let autoPaused = false
  const result = await update((data) => {
    const currentRun = data.runs.find((item) => item.id === run.id)
    if (outcome.status === 'unchanged') sessionToClean = currentRun?.sessionId
    const currentTask = data.tasks.find((item) => item.id === run.taskId)
    const wasPaused = currentTask?.paused ?? false
    const finished = finish(data, run.id, outcome, Date.now())
    autoPaused = Boolean(!wasPaused && currentTask?.paused)
    return finished
  })
  if (sessionToClean) {
    const { cleanupSession } = await import('./runner')
    await cleanupSession(sessionToClean).catch(() => undefined)
  }
  if (!result || task.notify === 'never' || outcome.status === 'unchanged' || outcome.status === 'canceled') return
  await invoke('notify', task.name, notificationBody(outcome, autoPaused), result.sessionId).catch(() => undefined)
}

async function drain(manualId?: string) {
  if (draining || useSchedules.getState().failed) {
    if (manualId) toast(t('Another task is running. Try again later.'))
    return
  }
  draining = true
  try {
    const { runs, tasks } = useSchedules.getState()
    for (const run of runs.filter((r) => r.status === 'waiting')) {
      const task = tasks.find((item) => item.id === run.taskId)
      if (!task || !run.sessionId) continue
      const { inspectRun } = await import('./runner')
      const outcome: RunOutcome = await inspectRun(
        run.sessionId,
        run.replyId,
        task.notify === 'changes' && run.canCompare === true
      ).catch((error) => {
        const message = errorMessage(error)
        return message ? { status: 'failed' as const, error: message } : { status: 'failed' as const }
      })
      if (outcome.status !== 'waiting' && outcome.status !== 'running') await settle(task, run, outcome)
    }
    const blocked = networkBlockedTasks(tasks)
    if (
      !manualId &&
      !tasks.some((task) => !task.paused && task.nextAt !== null && task.nextAt <= Date.now() && !blocked.has(task.id))
    )
      return
    const job = await update((data) => claim(data, Date.now(), networkBlockedTasks(data.tasks), manualId))
    if (!job) return
    const { task, run } = job
    const controller = new AbortController()
    active = { id: run.id, controller }
    const timeout = setTimeout(() => controller.abort('timeout'), task.minutes * 60000)
    let outcome: RunOutcome
    try {
      const { executeTask } = await import('./runner')
      outcome = await executeTask(
        task,
        run,
        (sessionId, canCompare) =>
          update((data) => {
            const current = data.runs.find((item) => item.id === run.id)
            if (!current) return
            current.sessionId = sessionId
            current.canCompare = canCompare
          }),
        controller.signal
      )
      if (outcome.status === 'running') outcome = { ...outcome, status: 'waiting' }
    } catch (error) {
      const message = errorMessage(error)
      outcome = message ? { status: 'failed', error: message } : { status: 'failed' }
    } finally {
      clearTimeout(timeout)
      active = undefined
    }
    if (controller.signal.aborted) outcome = { status: controller.signal.reason === 'timeout' ? 'timeout' : 'canceled' }
    await settle(task, run, outcome)
  } finally {
    draining = false
    await arm()
  }
}
export function runNow(id: string) {
  void drain(id).catch(fail)
}

export async function startScheduler() {
  if (initialized) return
  initialized = true
  try {
    const data = dataSchema.parse(await invoke('load'))
    const interrupted = data.runs.filter((run) => run.status === 'running')
    for (const run of interrupted) finish(data, run.id, { status: 'interrupted' }, Date.now())
    if (interrupted.length) await invoke('save', data)
    useSchedules.setState({ ...data, ready: true })
    const tick = () => {
      void drain().catch(fail)
    }
    window.electronAPI.onScheduleTick(tick)
    window.addEventListener('online', tick)
    window.addEventListener('offline', tick)
    settingsStore.subscribe((current, previous) => {
      if (
        !navigator.onLine &&
        (current.providers !== previous.providers || current.customProviders !== previous.customProviders)
      )
        tick()
    })
    tick()
  } catch {
    fail()
  }
}
