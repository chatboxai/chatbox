// @vitest-environment jsdom

import { InMemorySessionRepository } from '@chatbox/core/testing'
import { openSessionChatExport } from '@chatbox/core/utils/chat-export'
import type { Message, Session, SessionThread } from '@shared/types'
import { createMessage } from '@shared/types'
import { JSDOM } from 'jsdom'
import { expect, test, vi } from 'vitest'

Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: vi.fn(
    (query: string): MediaQueryList => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(() => false),
    })
  ),
})

vi.mock('@/platform', () => ({
  default: {
    type: 'desktop',
    exporter: { exportByUrl: vi.fn(), exportImageFile: vi.fn() },
  },
}))

import {
  finalAnswerThreads,
  formatChatAsHtml,
  formatChatAsInteractiveHtml,
  formatChatAsMarkdown,
  formatChatAsTxt,
} from './format-chat'

function message(id: string, role: 'user' | 'assistant', text: string): Message {
  const value = createMessage(role, text)
  value.id = id
  return value
}

function withSteps(answer: Message): Message {
  return {
    ...answer,
    contentParts: [
      { type: 'reasoning', text: 'hidden-thought' },
      { type: 'text', text: 'intermediate-narration' },
      {
        type: 'tool-call',
        toolName: 'lookup',
        toolCallId: `call-${answer.id}`,
        state: 'result',
        args: { query: 'hidden-query' },
        result: 'hidden-result',
      },
      ...answer.contentParts,
    ],
  }
}

function backgroundNotification(): Message {
  return {
    ...message('notification', 'user', 'automated-task-details'),
    backgroundTask: {
      id: 'task',
      type: 'image_generation',
      status: 'completed',
      recordId: 'record',
      startedAt: 1,
      finishedAt: 2,
      elapsedMs: 1,
      summary: 'done',
    },
  }
}

const processDetails = /hidden-thought|hidden-query|hidden-result|intermediate-narration|lookup|automated-task-details/

test.each([
  ['Markdown', formatChatAsMarkdown],
  ['TXT', formatChatAsTxt],
  ['HTML', formatChatAsHtml],
] as const)('%s keeps the conversation and multipart answers without intermediate steps', async (_name, format) => {
  const reply = withSteps(message('reply', 'assistant', 'First paragraph'))
  reply.contentParts.push(
    { type: 'text', text: 'Second paragraph' },
    { type: 'text', text: 'replay-only', protocolOnly: true }
  )
  const legacy = message('legacy', 'assistant', 'Non-streaming answer')
  legacy.isStreamingMode = false
  legacy.contentParts.push({ type: 'reasoning', text: 'hidden-thought' })
  const unfinished = withSteps(message('unfinished', 'assistant', ''))
  const summary = { ...message('summary', 'assistant', 'internal-summary'), isSummary: true }
  const messages = [
    message('user', 'user', 'Question'),
    backgroundNotification(),
    reply,
    legacy,
    unfinished,
    summary,
    createMessage('tool', 'tool-output'),
  ]
  const threads = [{ name: 'Thread', messages }]
  const exported = await format('Session', finalAnswerThreads(threads))
  expect(exported).toContain('Question')
  expect(exported).toContain('First paragraph')
  expect(exported).toContain('Second paragraph')
  expect(exported).toContain('Non-streaming answer')
  expect(exported).not.toMatch(processDetails)
  expect(exported).not.toMatch(/replay-only|internal-summary|tool-output/)
  const unfiltered = await format('Session', threads)
  expect(unfiltered).toContain('hidden-result')
  expect(unfiltered).toContain('automated-task-details')
})

test('interactive final answers keep branch navigation without embedding the tool calls', async () => {
  const repository = new InMemorySessionRepository()
  await repository.seedSession({
    id: 'session',
    name: 'Session',
    messages: [message('question', 'user', 'Question'), withSteps(message('active', 'assistant', 'First answer'))],
    messageForksHash: {
      question: {
        position: 0,
        createdAt: 1,
        lists: [
          { id: 'selected', messages: [] },
          {
            id: 'saved',
            messages: [backgroundNotification(), withSteps(message('other', 'assistant', 'Second answer'))],
          },
        ],
      },
    },
  })
  const source = await openSessionChatExport(repository.rowStore, repository, 'session')
  if (!source) throw new Error('Missing session')
  expect(await formatChatAsInteractiveHtml(source, false)).toContain('hidden-result')
  const html = await formatChatAsInteractiveHtml(source, false, true)
  expect(html).not.toMatch(processDetails)
  const dom = new JSDOM(html, { runScripts: 'dangerously' })
  const root = dom.window.document.getElementById('chatbox-export-root')
  expect(root?.textContent).toContain('First answer')
  root?.querySelector<HTMLButtonElement>('[data-fork-action="next"]')?.click()
  expect(root?.textContent).toContain('Second answer')
  expect(root?.textContent).toContain('Question')
  dom.window.close()
})

test('exports previewable HTML code blocks without interactive controls', async () => {
  const threads: SessionThread[] = [
    {
      id: 'thread-1',
      name: 'Thread',
      createdAt: 0,
      messages: [createMessage('assistant', '```html\n<div>previewable-export</div>\n```')],
    },
  ]

  const html = await formatChatAsHtml('Session', threads)

  expect(html).toContain('previewable-export')
  expect(html).not.toContain('<button')
})

test('interactive HTML contains only the requested archived thread', async () => {
  const session: Session = {
    id: 'session',
    name: 'Session title',
    messages: [message('current', 'user', 'Current thread question')],
    threads: [
      {
        id: 'archive',
        name: 'Archived',
        createdAt: 1,
        messages: [message('history', 'user', 'Archived thread question')],
      },
    ],
  }
  const repository = new InMemorySessionRepository()
  await repository.seedSession(session)
  const source = await openSessionChatExport(repository.rowStore, repository, session.id)
  if (!source) throw new Error('Export source missing')

  const html = await formatChatAsInteractiveHtml(source, { threadId: 'archive' })
  const dom = new JSDOM(html, { runScripts: 'dangerously' })
  const text = dom.window.document.getElementById('chatbox-export-root')?.textContent
  expect(text).toContain('Archived thread question')
  expect(text).not.toContain('Current thread question')
})

test('interactive HTML renders only the active path and restores nested branch selections', async () => {
  const outerPivot = message('outer-pivot', 'user', 'outer question')
  const outerSummary = message('outer-summary', 'assistant', 'outer summary')
  outerSummary.isSummary = true
  const outerActive = message('outer-active', 'assistant', 'outer active')
  const innerPivot = message('inner-pivot', 'user', 'inner question')
  const innerActive = message('inner-active', 'assistant', 'inner active')
  const innerSaved = message('inner-saved', 'assistant', 'inner saved')
  const forks: NonNullable<Session['messageForksHash']> = {
    [outerPivot.id]: {
      position: 0,
      createdAt: 1,
      lists: [
        { id: 'outer-active-list', messages: [] },
        { id: 'outer-saved-list', messages: [innerPivot, innerActive] },
      ],
    },
    [innerPivot.id]: {
      position: 0,
      createdAt: 2,
      lists: [
        { id: 'inner-active-list', messages: [] },
        { id: 'inner-saved-list', messages: [innerSaved] },
      ],
    },
  }

  const applicationSession: Session = {
    id: 'session',
    name: 'Nested forks',
    messages: [outerPivot, outerSummary, outerActive],
    messageForksHash: forks,
  }
  const repository = new InMemorySessionRepository()
  await repository.seedSession(applicationSession)
  const source = await openSessionChatExport(repository.rowStore, repository, applicationSession.id)
  if (!source) throw new Error('Export source missing')
  const reads = vi.spyOn(repository.rowStore, 'readMessages')
  const html = await formatChatAsInteractiveHtml(source, false)
  expect(reads.mock.calls.some(([req]) => req.messageIds.length > 1)).toBe(true)
  const dom = new JSDOM(html, { runScripts: 'dangerously' })
  const { document } = dom.window
  const pageText = () => document.getElementById('chatbox-export-root')?.textContent ?? ''
  const clickFork = async (forkId: string, direction: 'next' | 'prev') => {
    const button = document.querySelector<HTMLButtonElement>(
      `button[data-fork-id="${forkId}"][data-fork-action="${direction}"]`
    )
    expect(button).not.toBeNull()
    button?.click()
    const result = await repository.executeSessionCommand(applicationSession.id, {
      type: 'structure',
      operation: { action: 'fork-switch', pivotId: forkId, target: direction },
    })
    expect(result.delta.structureResult?.applied).toBe(true)
    const window = await repository.readSessionTranscriptWindow({
      sessionId: applicationSession.id,
      origin: 'head',
      limit: 50,
    })
    expect(
      Array.from(document.querySelectorAll<HTMLElement>('[data-message-id]'), (element) => element.dataset.messageId)
    ).toEqual(window?.messages.map((row) => row.messageId))
  }

  expect(document.querySelectorAll('.chatbox-export-message')).toHaveLength(3)
  expect(
    Array.from(document.querySelectorAll<HTMLElement>('[data-message-id]'), (element) => element.dataset.messageId)
  ).toEqual(applicationSession.messages.map((message) => message.id))
  expect(pageText()).toContain('outer active')
  expect(pageText()).toContain('outer summary')
  expect(pageText()).not.toContain('inner active')

  await clickFork(outerPivot.id, 'next')
  expect(pageText()).not.toContain('outer active')
  expect(pageText()).toContain('outer summary')
  expect(pageText()).toContain('inner active')

  await clickFork(innerPivot.id, 'next')
  expect(pageText()).not.toContain('inner active')
  expect(pageText()).toContain('inner saved')

  await clickFork(outerPivot.id, 'prev')
  expect(pageText()).toContain('outer active')
  expect(pageText()).not.toContain('inner saved')

  await clickFork(outerPivot.id, 'next')
  expect(pageText()).toContain('inner saved')
  expect(pageText()).not.toContain('inner active')
  dom.window.close()
})

test('both HTML formats use the session title for an unnamed active thread', async () => {
  const repository = new InMemorySessionRepository()
  await repository.seedSession({
    id: 'unnamed',
    name: 'Session title',
    threadName: '',
    messages: [message('hello', 'user', 'Hello')],
  })
  const source = await openSessionChatExport(repository.rowStore, repository, 'unnamed')
  if (!source) throw new Error('Export source missing')
  const ordinary = new JSDOM(await formatChatAsHtml(source.header.name, source.formattedThreads(false)))
  const interactive = new JSDOM(await formatChatAsInteractiveHtml(source, false), { runScripts: 'dangerously' })
  expect(ordinary.window.document.querySelector('h2')?.textContent).toBe('1. Session title')
  expect(interactive.window.document.querySelector('h2')?.textContent).toBe('1. Session title')
  ordinary.window.close()
  interactive.window.close()
})
