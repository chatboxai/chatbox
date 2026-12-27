import type { Message } from '@chatbox/core'
import { textTokenCounter } from '@chatbox/core/generation'
import { attachToolOutputBudget, DEFAULT_TOOL_OUTPUT_BUDGET } from '@chatbox/core/generation/tool-output-budget'
import { resourceLibraryView } from '@chatbox/core/session/resource-library'
import { InMemoryBlobStorage } from '@chatbox/core/testing'
import { type ToolSet, tool } from 'ai'
import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { LocalWorkMode, WORK_INSTRUCTIONS } from './LocalWorkMode'
import { MobileExecutionService } from './MobileExecutionService'
import { workspaceInputPath, workspaceLibraryPath } from './workspace-inputs'
import type { LocalWorkspacePort, LocalWorkspaceSeedPort } from './workspace-port'

function fixture() {
  const workspace: LocalWorkspacePort & LocalWorkspaceSeedPort = {
    snapshot: vi.fn(async () => ({})),
    commit: vi.fn(async () => {}),
    readText: vi.fn(async () => ''),
    readBase64: vi.fn(async () => ''),
    seed: vi.fn(async () => ({ unplaced: [] })),
    deliver: vi.fn(async () => ({ path: 'artifacts/report.txt', name: 'report.txt', mimeType: 'text/plain', size: 0 })),
  }
  const calendarRead = vi.fn(async () => ({ events: [] }))
  const photosSelect = vi.fn(async () => ({ files: [] }))
  const work = new LocalWorkMode(workspace, new MobileExecutionService(), () => [
    {
      id: 'calendar',
      description: 'Calendar',
      load: async () => ({ calendar_read: tool({ inputSchema: z.object({}), execute: calendarRead }) }),
    },
    {
      id: 'photos',
      description: 'Photos',
      load: async () => ({ photos_select: tool({ inputSchema: z.object({}), execute: photosSelect }) }),
    },
  ])
  return { work, workspace, calendarRead, photosSelect }
}
const execute = (tools: ToolSet, name: string, input: unknown) =>
  tools[name].execute?.(input, { toolCallId: name, messages: [], context: undefined })

describe('local load_skill contract', () => {
  it('exposes a short catalog and activates only the selected system skill', async () => {
    const { work, workspace, calendarRead, photosSelect } = fixture()
    const { tools, active } = await work.createTools({
      sessionId: 'one',
      skillPreferences: { spreadsheets: true, presentations: true },
      modelName: 'custom',
      capabilities: ['calendar', 'photos'],
      signal: new AbortController().signal,
    })
    expect(active.has('load_skill')).toBe(true)
    expect(tools.load_tools).toBeUndefined()
    expect(tools.install_skill).toBeUndefined()
    expect(active.has('calendar_read')).toBe(false)
    expect(tools.load_skill.description).toContain('spreadsheets:')
    expect(tools.load_skill.description).not.toContain('docs.readSpreadsheet')
    expect(WORK_INSTRUCTIONS).not.toContain('docs.writePresentation')
    const result = await execute(tools, 'load_skill', { name: 'calendar' })
    expect(result).toHaveProperty('instructions', expect.stringContaining('calendar_read'))
    expect(active.has('calendar_read')).toBe(true)
    expect(active.has('photos_select')).toBe(false)
    expect(calendarRead).not.toHaveBeenCalled()
    expect(photosSelect).not.toHaveBeenCalled()
    expect(workspace.snapshot).not.toHaveBeenCalled()
    await execute(tools, 'calendar_read', {})
    expect(calendarRead).toHaveBeenCalledOnce()
  })

  it('loads document task instructions without exposing system schemas and validates name arguments', async () => {
    const { work } = fixture()
    const { tools, active } = await work.createTools({
      sessionId: 'one',
      skillPreferences: { spreadsheets: true, presentations: true },
      modelName: 'custom',
      capabilities: [],
      signal: new AbortController().signal,
    })
    for (const name of ['spreadsheets', 'presentations', 'websites'])
      expect(await execute(tools, 'load_skill', { name })).toHaveProperty('instructions')
    expect(await execute(tools, 'load_skill', { name: 'health' })).toHaveProperty(
      'error',
      expect.stringContaining('not enabled or available')
    )
    await expect(execute(tools, 'load_skill', { group: 'spreadsheets' })).rejects.toThrow()
    expect(active.has('calendar_read')).toBe(false)
    const output = await execute(tools, 'load_skill', { name: 'presentations' })
    expect(
      await tools.load_skill.toModelOutput?.({ toolCallId: 'load', input: { name: 'presentations' }, output })
    ).toMatchObject({ type: 'text', value: expect.stringContaining('docs.writePresentation') })
  })
})

it('uses the conversation device selection when restoring a paused request', async () => {
  const { work } = fixture()
  const preferences = { documents: true, calendar: false }
  const { tools, active } = await work.createTools(
    {
      sessionId: 'device-selected',
      modelName: 'custom',
      capabilities: ['calendar'],
      skillPreferences: preferences,
      signal: new AbortController().signal,
    },
    {},
    true
  )
  expect(tools.calendar_read).toBeDefined()
  expect(active.has('calendar_read')).toBe(true)
  expect(await execute(tools, 'load_skill', { name: 'calendar' })).not.toHaveProperty('error')
})

it('makes product information discoverable and loadable in the shared mobile work runtime', async () => {
  const { work } = fixture()
  const context = { sessionId: 'product', modelName: 'custom', signal: new AbortController().signal }
  const { tools } = await work.createTools(context)
  expect(tools.load_skill.description).toContain('chatbox-product-info:')
  expect(await execute(tools, 'load_skill', { name: 'chatbox-product-info' })).toMatchObject({
    instructions: expect.stringContaining('https://chatboxai.app/llms.txt'),
  })
  expect(tools.chatbox_cli).toBeUndefined()
  const disabled = await work.createTools({ ...context, skillPreferences: { 'chatbox-product-info': false } })
  expect(disabled.tools.load_skill.description).not.toContain('chatbox-product-info:')
  expect(await execute(disabled.tools, 'load_skill', { name: 'chatbox-product-info' })).toHaveProperty('error')
})

it('registers the host CLI only while product info is enabled', async () => {
  const { workspace } = fixture()
  const host = vi.fn(() => ({
    getSettings: () => {
      throw new Error('Not used by capabilities')
    },
    refreshAccount: async () => false,
    getVersion: async () => ({ installedVersion: '1', platform: 'test' }),
    listChats: async () => ({ items: [], total: 0, nextCursor: null }),
    readChatPage: async () => null,
  }))
  const work = new LocalWorkMode(workspace, new MobileExecutionService(), undefined, undefined, host)
  const context = { sessionId: 'cli', modelName: 'custom', signal: new AbortController().signal }
  const { tools, active } = await work.createTools(context)
  expect(active.has('chatbox_cli')).toBe(true)
  expect(await execute(tools, 'chatbox_cli', { argv: ['capabilities'] })).toMatchObject({ readOnly: true })
  const disabled = await work.createTools({ ...context, skillPreferences: { 'chatbox-product-info': false } })
  expect(disabled.tools.chatbox_cli).toBeUndefined()
  expect(disabled.active.has('chatbox_cli')).toBe(false)
  expect(host).toHaveBeenCalledTimes(1)
})

it('keeps the head of script output within the call budget', async () => {
  const { work } = fixture()
  const stdout = Array.from({ length: 800 }, (_, index) => `row ${index}`).join('\n')
  vi.spyOn(work.execution, 'execute').mockResolvedValue({ stdout, files: {} })
  const { tools } = await work.createTools({
    sessionId: 'budget',
    modelName: 'custom',
    signal: new AbortController().signal,
  })
  const countTokens = textTokenCounter('default')
  const options = attachToolOutputBudget(
    { toolCallId: 'code', messages: [], context: undefined },
    { ...DEFAULT_TOOL_OUTPUT_BUDGET, maxTokens: 500, countTokens }
  )

  const result = (await tools.code_execution.execute?.({ code: 'console.log(rows)' }, options)) as { stdout: string }

  expect(countTokens(result.stdout)).toBeLessThanOrEqual(560)
  expect(result.stdout.startsWith('row 0\n')).toBe(true)
  expect(result.stdout).toMatch(
    /\n\[\d+ more characters omitted; write large output to a file and read it in parts\.\]$/
  )
  const unbounded = (await execute(tools, 'code_execution', { code: 'console.log(rows)' })) as { stdout: string }
  expect(unbounded.stdout).toBe(stdout)
})

it('commits and reports deletions from a successful execution', async () => {
  const { work, workspace } = fixture()
  vi.spyOn(work.execution, 'execute').mockResolvedValue({
    stdout: '',
    files: { 'output/b.txt': { base64: 'aGk=' } },
    deleted: ['output/a.txt'],
  })
  const { tools } = await work.createTools({
    sessionId: 'move',
    modelName: 'custom',
    signal: new AbortController().signal,
  })
  const result = await execute(tools, 'code_execution', { code: `await files.move('output/a.txt', 'output/b.txt')` })
  expect(result).toMatchObject({ exitCode: 0, files: ['output/b.txt'], deleted: ['output/a.txt'] })
  expect(workspace.commit).toHaveBeenCalledWith(
    'move',
    { 'output/b.txt': { base64: 'aGk=' } },
    expect.any(AbortSignal),
    ['output/a.txt']
  )
  expect(tools.code_execution.description).toContain('files.extract')
})

it('returns runtime guidance while discarding files from failed execution', async () => {
  const { work, workspace } = fixture()
  vi.spyOn(work.execution, 'execute').mockResolvedValue({
    stdout: 'started',
    error: "'require' is not defined",
    files: { 'output/partial.txt': { base64: 'aGk=' } },
  })
  const { tools } = await work.createTools({
    sessionId: 'failure',
    modelName: 'custom',
    signal: new AbortController().signal,
  })
  const result = await execute(tools, 'code_execution', { code: 'require("fs")' })
  expect(result).toMatchObject({
    stdout: 'started',
    exitCode: 1,
    files: [],
    error: expect.stringContaining('files.readText'),
  })
  expect(workspace.commit).not.toHaveBeenCalled()
  expect(tools.code_execution.description).toContain('QuickJS')
  expect(tools.code_execution.description).toContain('files.readBase64')
})

describe('workspace seed for a generation', () => {
  it('seeds the window messages with the session library united with the path', async () => {
    const { work, workspace } = fixture()
    const blobs = new InMemoryBlobStorage()
    const report = { name: 'report.csv', storageKey: 'parsed-report', id: 'report' }
    const old = { name: 'old.txt', storageKey: 'parsed-old', id: 'old' }
    const messages: Message[] = [
      {
        id: 'user',
        role: 'user',
        contentParts: [{ type: 'text', text: 'Compare' }],
        files: [{ ...report, fileType: 'text/csv' }],
      },
      { id: 'answer', role: 'assistant', contentParts: [] },
    ]
    const resources = resourceLibraryView('one', 3, [
      { id: 'file:old', kind: 'file', name: 'old.txt', storageKey: 'parsed-old', fileId: 'old', registeredAt: 1 },
    ])

    await work.seedForGeneration(
      {
        session: { id: 'one' },
        messages,
        targetMessageIndex: 1,
        resources,
        history: {
          userMessageCount: 1,
          hasAssistantMessage: false,
          hasLegacyCommandHistory: false,
          sandboxSeedAttachments: [report],
          fileResourceKeys: ['parsed-report'],
        },
      },
      blobs
    )

    expect(workspace.seed).toHaveBeenCalledWith('one', [messages[0]], blobs, [old, report])
  })

  it('reports library files the workspace could not hold and fails their reads with the reason', async () => {
    const { work, workspace } = fixture()
    const contract = { id: 'contract', name: 'contract.pdf', storageKey: 'parsed-contract' }
    vi.mocked(workspace.seed).mockResolvedValueOnce({ unplaced: [contract] })
    const request = { session: { id: 'one' }, messages: [], targetMessageIndex: 0 }

    const note = await work.seedForGeneration(request, new InMemoryBlobStorage())

    expect(note).toContain('1 session files from earlier turns, threads, or branches are not in the workspace')
    expect(note).toContain('contract.pdf')
    const { tools } = await work.createTools({ sessionId: 'one', modelName: 'm', signal: new AbortController().signal })
    for (const path of [workspaceLibraryPath(contract), workspaceInputPath(contract)])
      await expect(execute(tools, 'read_file', { path })).rejects.toThrow(
        'contract.pdf is not in the workspace because the workspace is full'
      )
    await expect(execute(tools, 'parse_file', { path: workspaceLibraryPath(contract) })).rejects.toThrow(
      'not in the workspace because the workspace is full'
    )
    expect(workspace.readBase64).not.toHaveBeenCalled()

    // A later seed that places every file clears the notice and the read guard.
    expect(await work.seedForGeneration(request, new InMemoryBlobStorage())).toBe('')
    await execute(tools, 'read_file', { path: workspaceLibraryPath(contract) })
    expect(workspace.readBase64).toHaveBeenCalledWith('one', workspaceLibraryPath(contract))
  })
})
