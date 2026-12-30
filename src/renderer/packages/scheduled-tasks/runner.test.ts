import { GenerationRuntimeStore } from '@chatbox/core/generation'
import { createMessage } from '@shared/types'
import { getMessageText } from '@shared/utils/message'
import { beforeEach, expect, it, vi } from 'vitest'
import { cancelWaitingSession, cleanupSession, executeTask, inspectRun, readOutcome } from './runner'
import { type Run, taskDefaults } from './schedule'

const mocks = vi.hoisted(() => ({
  submit: vi.fn(),
  modifyMessage: vi.fn(async () => {}),
  stop: vi.fn(async () => {}),
  stopAll: vi.fn(async () => {}),
  read: vi.fn(),
  tail: vi.fn(),
  createSession: vi.fn(async (_session?: { settings?: Record<string, unknown> }) => ({ id: 'session' })),
  deleteSession: vi.fn(async () => {}),
  setKnowledgeBases: vi.fn(),
  setUiState: vi.fn(),
}))
const runtimeStore = vi.hoisted(() => ({ current: undefined as GenerationRuntimeStore | undefined }))
vi.mock('@/app/renderer-application', () => ({
  rendererApplication: {
    sessions: {
      createSession: mocks.createSession,
      readSessionMessages: mocks.read,
      readSessionTranscriptWindow: mocks.tail,
    },
    get generationRuntime() {
      return runtimeStore.current
    },
  },
}))
vi.mock('@/adapters', () => ({ createModel: vi.fn() }))
vi.mock('@/stores/session/crud', () => ({ deleteSession: mocks.deleteSession }))
vi.mock('@/stores/session/session-settings', () => ({ getSessionSettings: vi.fn() }))
vi.mock('@/stores/session/messages', () => ({
  modifyMessage: mocks.modifyMessage,
  submitNewUserMessage: mocks.submit,
}))
vi.mock('@/stores/session/generation-cancellation', () => ({
  stopMessageGeneration: mocks.stop,
  stopAllMessageGenerations: mocks.stopAll,
}))
vi.mock('@/stores/sessionHelpers', () => ({ initEmptyChatSession: () => ({}) }))
vi.mock('@/stores/uiStore', () => ({
  uiStore: { setState: mocks.setUiState, getState: () => ({ setSessionKnowledgeBases: mocks.setKnowledgeBases }) },
}))

const task = taskDefaults('demo', 'model')
const run: Run = {
  id: crypto.randomUUID(),
  taskId: task.id,
  name: 'test',
  due: 1,
  started: 1,
  manual: false,
  status: 'running',
}
const reply = createMessage('assistant', 'scheduled result')
beforeEach(() => {
  vi.clearAllMocks()
  runtimeStore.current = new GenerationRuntimeStore()
  mocks.read.mockResolvedValue({ messages: [reply] })
  mocks.tail.mockResolvedValue({ messages: [{ message: createMessage('assistant', 'user follow-up') }] })
})

it.each(['before', 'after'])(
  'targets just the scheduled message when aborted %s placeholder insertion',
  async (phase) => {
    const controller = new AbortController()
    mocks.submit.mockImplementation((_, params) => {
      if (phase === 'before') controller.abort()
      params.onAssistantMessageReady?.(reply.id)
      if (phase === 'after') controller.abort()
      return Promise.resolve()
    })
    await executeTask(task, run, async () => {}, controller.signal)
    expect(mocks.stopAll).not.toHaveBeenCalled()
    expect(mocks.stop).toHaveBeenCalledExactlyOnceWith('session', reply.id)
  }
)

it('retains the paused message ID and reads that reply after approval even if the chat advanced', async () => {
  mocks.submit.mockImplementation(async (_, params) => params.onAssistantMessageReady?.(reply.id))
  mocks.read.mockResolvedValueOnce({ messages: [{ ...reply, contentParts: [{ type: 'tool-call', state: 'paused' }] }] })
  const paused = await executeTask(task, run, async () => {}, new AbortController().signal)
  expect(paused).toMatchObject({ status: 'waiting', replyId: reply.id })
  expect(await inspectRun('session', paused.replyId, false)).toMatchObject({ status: 'completed', replyId: reply.id })
  expect(mocks.read).toHaveBeenLastCalledWith({ sessionId: 'session', messageIds: [reply.id] })
  expect(mocks.tail).not.toHaveBeenCalled()
})

it.each(['first run', 'deleted reply', 'empty reply', 'marker only'])(
  'keeps the result and requests a full report without a usable comparison (%s)',
  async (scenario) => {
    const marker = createMessage('assistant', '[NO_CHANGE]')
    const monitor = { ...task, notify: 'changes' as const }
    if (scenario !== 'first run') {
      const previous = createMessage('assistant', scenario === 'marker only' ? '[NO_CHANGE]' : '  ')
      monitor.previousSession = 'old'
      monitor.previousReply = previous.id
      mocks.read.mockResolvedValueOnce(scenario === 'deleted reply' ? null : { messages: [previous] })
    }
    mocks.read.mockResolvedValue({ messages: [marker] })
    mocks.submit.mockImplementation(async (_, params) => params.onAssistantMessageReady(marker.id))
    const attach = vi.fn()
    const outcome = await executeTask(monitor, run, attach, new AbortController().signal)
    expect(attach).toHaveBeenCalledWith('session', false)
    expect(outcome).toMatchObject({ status: 'completed', replyId: marker.id })
    const prompt = getMessageText(mocks.submit.mock.calls[0][1].newUserMsg)
    expect(prompt).not.toContain('[NO_CHANGE]')
    expect(prompt).not.toContain('previousResult')
  }
)

it('accepts the no-change marker only after providing a previous result', async () => {
  const marker = createMessage('assistant', '[NO_CHANGE]')
  const monitor = { ...task, notify: 'changes' as const, previousSession: 'old', previousReply: reply.id }
  mocks.read.mockResolvedValueOnce({ messages: [reply] }).mockResolvedValueOnce({ messages: [marker] })
  mocks.submit.mockImplementation(async (_, params) => params.onAssistantMessageReady(marker.id))
  const attach = vi.fn()
  const outcome = await executeTask(monitor, run, attach, new AbortController().signal)
  expect(attach).toHaveBeenCalledWith('session', true)
  expect(outcome.status).toBe('unchanged')
  const prompt = getMessageText(mocks.submit.mock.calls[0][1].newUserMsg)
  expect(prompt).toContain('[NO_CHANGE]')
  expect(prompt).toContain(JSON.stringify({ previousResult: 'scheduled result' }))
})

it('does not attribute an unrelated reply to a submission rejected by the action guard', async () => {
  mocks.submit.mockResolvedValue(undefined)
  expect(await executeTask(task, run, async () => {}, new AbortController().signal)).toEqual({ status: 'failed' })
})

it('does not hardcode maxTokens on created sessions', async () => {
  mocks.submit.mockImplementation(async (_, params) => params.onAssistantMessageReady?.(reply.id))
  await executeTask(task, run, async () => {}, new AbortController().signal)
  const created = mocks.createSession.mock.calls[0]?.[0]
  expect(created?.settings).not.toHaveProperty('maxTokens')
})

it('captures assistant error messages and completed reply previews', () => {
  const errored = { ...createMessage('assistant', ''), error: 'API key expired (401)' }
  expect(readOutcome(errored, false)).toMatchObject({ status: 'failed', error: 'API key expired (401)' })
  const unchanged = createMessage('assistant', '[NO_CHANGE]')
  expect(readOutcome(unchanged, true)).toEqual({ status: 'unchanged', tokens: undefined })
  const completed = createMessage('assistant', '  Line 1\n\nLine 2  ')
  expect(readOutcome(completed, false)).toMatchObject({
    status: 'completed',
    replyId: completed.id,
    preview: 'Line 1 Line 2',
  })
})

it('cleans up temporary sessions and terminally cancels paused approval tool calls without resuming generation', async () => {
  await cleanupSession('temp-session')
  expect(mocks.setKnowledgeBases).toHaveBeenCalledWith('temp-session', [])
  expect(mocks.deleteSession).toHaveBeenCalledWith('temp-session')
  const runtime = runtimeStore.current
  if (!runtime) throw new Error('missing runtime')
  const state = runtime.start('session', reply.id)
  runtime.setPhase('session', reply.id, 'paused', state)
  mocks.read.mockResolvedValueOnce({
    messages: [
      {
        ...reply,
        generating: false,
        contentParts: [
          {
            type: 'tool-call',
            state: 'paused',
            toolCallId: 'call-1',
            toolName: 'run_command',
            args: {},
            pauseReason: { type: 'user_exec_approval', command: 'rm -rf /tmp/x' },
          },
        ],
      },
    ],
  })
  await cancelWaitingSession('session', reply.id)
  expect(mocks.modifyMessage).toHaveBeenCalledWith(
    'session',
    expect.objectContaining({
      id: reply.id,
      generating: false,
      finishReason: 'canceled',
      contentParts: [
        expect.objectContaining({
          toolCallId: 'call-1',
          state: 'error',
          pauseReason: undefined,
          result: { error: 'Tool execution stopped by user.' },
        }),
      ],
    }),
    true
  )
  expect(runtime.get('session', reply.id)).toBeUndefined()
  expect(mocks.submit).not.toHaveBeenCalled()
})

it('follows retargeted continuation IDs for Stop and final inspection without adopting unrelated replies', async () => {
  const continuation = createMessage('assistant', 'final continuation output')
  const unrelated = createMessage('assistant', 'unrelated reply')
  const controller = new AbortController()
  mocks.submit.mockImplementation((_, params) => {
    const runtime = runtimeStore.current
    if (!runtime) throw new Error('missing runtime')
    params.onAssistantMessageReady?.(reply.id)
    const state = runtime.start('session', reply.id)
    runtime.start('session', unrelated.id)
    runtime.retarget('session', reply.id, continuation.id, state)
    controller.abort('canceled')
    return Promise.resolve()
  })
  mocks.read.mockImplementation(async ({ messageIds }: { messageIds: string[] }) => ({
    messages: messageIds.includes(continuation.id) ? [continuation] : [reply],
  }))
  const outcome = await executeTask(task, run, async () => {}, controller.signal)
  expect(mocks.stop).toHaveBeenCalledExactlyOnceWith('session', continuation.id)
  expect(mocks.read).toHaveBeenLastCalledWith({ sessionId: 'session', messageIds: [continuation.id] })
  expect(outcome).toMatchObject({ status: 'completed', replyId: continuation.id, preview: 'final continuation output' })
})
