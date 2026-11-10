import {
  fitLines,
  fitTextHead,
  getToolOutputBudget,
  type ToolOutputBudget,
} from '@chatbox/core/generation/tool-output-budget'
import {
  BUILT_IN_BROWSER_LOAD_FAILED,
  BUILT_IN_BROWSER_MAX_TABS,
  BUILT_IN_BROWSER_MAX_UPLOAD_FILES,
  BUILT_IN_BROWSER_PAGE_CRASHED,
  BUILT_IN_BROWSER_TOOL_NAME,
  type BuiltInBrowserCommand,
  type BuiltInBrowserDownload,
  type BuiltInBrowserPageEvents,
  type BuiltInBrowserPageView,
  type BuiltInBrowserRunPage,
  type BuiltInBrowserUploadFile,
  builtInBrowserCommandOf,
} from '@shared/built-in-browser'
import type { SandboxProvider } from '@shared/sandbox-provider'
import { TASK_SANDBOX_EXTRA_WRITE_PATHS } from '@shared/task-sandbox'
import { VIEW_IMAGE_MAX_NORMALIZED_LENGTH } from '@shared/tools/view-image-batch'
import type { AppActionApprovalDetails } from '@shared/types'
import { formatFileSize } from '@shared/utils'
import { validatedToolSchema } from '@shared/validated-tool-schema'
import type { ToolSet } from 'ai'
import {
  trackAgentModeFullAccessBypass,
  trackBuiltInBrowserPageOpen,
  trackBuiltInBrowserPageResult,
} from '@/analytics/agent-mode'
import { requestAppActionApproval } from '@/packages/app-action-approval'
import type { BuiltInBrowser } from '@/platform/interfaces'
import { BUILT_IN_BROWSER_SKILL_NAME } from './built-in-browser-skill'
import { normalizeToolPathForPlatform } from './filesystem'
import { asRecord, numberField, stringField, toTextModelOutput } from './model-output'
import { remapPhantomHomePathForProvider } from './sandbox-paths'
import type { ImageToolResults } from './view-image'

const DEFAULT_READ_MAX_CHARS = 12_000
/** Smallest snapshot page the main process accepts as maxLength. */
const SNAPSHOT_MIN_PAGE_CHARS = 1000
const INTERACTIVE_PAGE_HINT =
  'This page was read as its visible text rather than an article. The snapshot command outlines its controls, fields and links with references to act on.'
const DEFAULT_RUN_TIMEOUT_MS = 5_000
const UPLOAD_TIMEOUT_MS = 20_000

interface BrowserToolInput {
  command: BuiltInBrowserCommand
  url?: string
  tab?: string
  newTab?: boolean
  page?: string
  code?: string
  maxLength?: number
  timeoutMs?: number
  scope?: string
  query?: string
  cursor?: string
  download?: boolean
  target?: string
  files?: string[]
}

/** The session's files the browser may hand to pages. */
export interface BrowserFileAccess {
  sessionId?: string
  provider?: SandboxProvider
  /** Real directories the user granted this session. */
  userWorkingDirectories?: string[]
  /** Agent Full Access skips the approval of uploads from outside the working directories. */
  fullAccess?: boolean
}

type ToolCallOptions = {
  abortSignal?: AbortSignal
  toolCallId: string
  approved?: boolean
  approvalDetails?: AppActionApprovalDetails
}

const USER_INTERACTED_NOTE =
  'The user clicked, typed or scrolled in this page since your last browser call. Their actions take priority; do not undo them.'

/** Names the page a read result describes and what happened on it since the previous result. */
function pageLines(record: Record<string, unknown> | null): string[] {
  const title = stringField(record, 'title')
  const url = stringField(record, 'url')
  const tab = stringField(record, 'tab')
  const page = stringField(record, 'page')
  const settled = record?.settledOperations
  const downloads = record?.downloads
  const tabs = record?.tabs
  return [
    title ? `Title: ${title}` : undefined,
    url ? `URL: ${url}` : undefined,
    tab ? `Tab: ${tab}` : undefined,
    page ? `Page: ${page}` : undefined,
    Array.isArray(tabs) && tabs.length ? `Open tabs: ${JSON.stringify(tabs)}` : undefined,
    record?.note === USER_INTERACTED_NOTE ? `Note: ${USER_INTERACTED_NOTE}` : undefined,
    Array.isArray(downloads) && downloads.length ? `Downloads: ${JSON.stringify(downloads)}` : undefined,
    Array.isArray(settled) && settled.length ? `Earlier runs finished: ${JSON.stringify(settled)}` : undefined,
  ].filter((line): line is string => line !== undefined)
}

function formatReadOutput(output: unknown): string {
  const record = asRecord(output)
  const error = stringField(record, 'error')
  if (error) return [`Error: ${error}`, ...pageLines(record)].join('\n')
  const content = stringField(record, 'content') ?? ''
  const originalLength = numberField(record, 'originalLength')
  const truncated = record?.truncated === true
  const header = [
    ...pageLines(record),
    ...(record?.readMode === 'text' ? [`Hint: ${INTERACTIVE_PAGE_HINT}`] : []),
    ...(content ? ['Content:'] : []),
  ].join('\n')
  const next =
    record?.maxLengthLimited === true
      ? 'Pass a larger maxLength (up to 50000) to read more.'
      : 'read always starts at the top of the page; use snapshot with query or scope, or run, to reach the rest.'
  const truncationHint =
    truncated && originalLength !== undefined
      ? `\n\n[Content truncated. Showing ${content.length} of ${originalLength} characters. ${next}]`
      : ''
  return `${header ? `${header}\n` : ''}${content}${truncationHint}`
}

function formatSnapshotOutput(output: unknown): string {
  const record = asRecord(output)
  const error = stringField(record, 'error')
  if (error) return [`Error: ${error}`, ...pageLines(record)].join('\n')
  const content = stringField(record, 'content') ?? ''
  const totalLines = numberField(record, 'totalLines') ?? 0
  const shownLines = content ? content.split('\n').length : 0
  const nextCursor = stringField(record, 'nextCursor')
  const limitedLines = numberField(record, 'limitedLines')
  const pageMaxLength = numberField(record, 'pageMaxLength')
  return [
    ...pageLines(record),
    record?.modal ? 'Snapshot of the open modal dialog; the rest of the page is inert until it closes:' : 'Snapshot:',
    content || '(no elements)',
    ...(record?.restarted
      ? ['[The cursor was for another page, query or scope, so this starts from the first line.]']
      : []),
    ...(nextCursor
      ? [
          `[Showing ${shownLines} of ${totalLines} lines. Pass cursor "${nextCursor}" with the same query and scope to continue.]`,
        ]
      : limitedLines !== undefined
        ? [
            `[Output limit reached after ${shownLines} of the ${limitedLines} lines this snapshot returned. ${pageMaxLength !== undefined ? `Pass maxLength=${pageMaxLength} to page through them with cursors.` : 'Narrow it with query or scope to see the rest.'}]`,
          ]
        : []),
    ...(record?.truncated
      ? ['[The page has more elements than one snapshot outlines; narrow it with scope or query.]']
      : []),
  ].join('\n')
}

const readModelOutput = toTextModelOutput(formatReadOutput)
const snapshotModelOutput = toTextModelOutput(formatSnapshotOutput)
const jsonModelOutput = toTextModelOutput((output) => JSON.stringify(output))

function isWindowsRenderer(): boolean {
  return typeof navigator !== 'undefined' && (navigator.userAgent ?? '').includes('Windows')
}

/**
 * The host directory of the session's local sandbox, where relative paths resolve, and the
 * directories an upload may read without approval: that directory, the directories the user
 * granted, and the sandbox's temp directory.
 */
async function fileScopeOf(
  access: BrowserFileAccess | undefined
): Promise<{ workingDirectory?: string; roots: string[] }> {
  const provider = access?.provider
  const sessionId = access?.sessionId
  let workingDirectory: string | undefined
  if (provider?.type === 'local' && sessionId) {
    await provider.init(sessionId).catch(() => undefined)
    workingDirectory = (await provider.resolveWorkingDirectory(sessionId).catch(() => null)) ?? undefined
  }
  const granted = provider?.getAcceptedExtraWritableDirs?.() ?? access?.userWorkingDirectories ?? []
  const roots = [
    ...(workingDirectory ? [workingDirectory] : []),
    ...granted.filter((dir) => dir.trim().length > 0),
    ...(isWindowsRenderer() ? [] : TASK_SANDBOX_EXTRA_WRITE_PATHS),
  ]
  return { workingDirectory, roots }
}

/** Pages on this computer: local files and loopback servers, including a bare host such as `localhost:3000`. */
function isLocalPageUrl(raw: string): boolean {
  const value = raw.trim()
  // Same scheme detection as the main process: `localhost:3000` is a host and port, not a scheme.
  const hasScheme = /^[a-z][a-z\d+.-]*:/i.test(value) && !/^[^/:]+:\d+(\/|$)/.test(value)
  try {
    const url = new URL(hasScheme ? value : `http://${value}`)
    if (url.protocol === 'file:') return true
    return /^https?:$/.test(url.protocol) && /^(localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|\[::1\])$/i.test(url.hostname)
  } catch {
    return false
  }
}

/** The main-frame load of the page failed or its renderer crashed; other errors leave the page undecided. */
function isPageFailure(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return message.includes(BUILT_IN_BROWSER_LOAD_FAILED) || message.includes(BUILT_IN_BROWSER_PAGE_CRASHED)
}

function siteOf(url: string): string {
  try {
    return new URL(url).host || url
  } catch {
    return url
  }
}

/** The page and every file an upload hands over, by canonical path, with the path requested when it differs. */
function describeUpload(url: string, requested: string[], files: BuiltInBrowserUploadFile[]): string {
  return [
    `Page: ${url}`,
    ...files.map((file, index) => {
      const via = requested[index] && requested[index] !== file.path ? `, requested as ${requested[index]}` : ''
      return `${file.path} (${formatFileSize(file.size)}${via})`
    }),
  ].join('\n')
}

function describeTool(options: { hasParseLink: boolean; screenshot: boolean }): string {
  const whenToUse = options.hasParseLink
    ? ' Slower than parse_link: prefer parse_link, and use this when it fails or is incomplete, or for local addresses.'
    : ''
  const screenshot = options.screenshot
    ? '\n- screenshot: capture the visible viewport of url or the current page.'
    : ''
  return `Chatbox's built-in browser, shown to the user in the conversation's side panel. Runs page JavaScript, reaches local addresses, and has the user's sign-ins.${whenToUse}
Commands:
- read: return the rendered text of url, or of the current page when url is omitted.
- snapshot: outline the controls, fields, links and structure of url or the current page, each control with a reference such as e12. Use it before interacting; filter with query, focus on a part with scope.
- run: run code, an async function body, on \`page\` from the latest result that has one; returns its status and value. To click, type or scroll, load the ${BUILT_IN_BROWSER_SKILL_NAME} skill first. With download, files the run downloads are saved to this conversation's download folder; their paths come back in the result, to read or copy with file tools.
- upload: hand local files to target, a file input or the control that opens the file picker, on \`page\`; the site uploads them itself.${screenshot}
Pages open in tabs of the side panel. Without tab, read${options.screenshot ? ', snapshot and screenshot' : ' and snapshot'} work in your own tab, the latest one opened for you: a url opens one when you have none, never loading in a tab the user opened, and without a url and a tab of your own you read the tab the user is viewing. run, upload and a snapshot cursor act on the tab their page or cursor came from. Pass tab to use another open tab, or newTab with url to open url beside your page, such as to compare pages. Open tabs marks the tab the user is viewing; when the user asks about the page they have open, pass that tab. A conversation keeps at most ${BUILT_IN_BROWSER_MAX_TABS} tabs; the user may close them.
If a page needs sign-in or a check only the user can do, ask them to do it in the side panel, then read again.`
}

/** The tab of a result and the conversation's open tabs, when it has more than one. */
function tabFields(page: Pick<BuiltInBrowserPageView, 'tab' | 'tabs'>) {
  return {
    ...(page.tab ? { tab: page.tab } : {}),
    ...(page.tabs?.length ? { tabs: page.tabs } : {}),
  }
}

/** The tab an observing command uses. */
function tabTarget(input: BrowserToolInput) {
  return {
    ...(input.tab ? { tab: input.tab } : {}),
    ...(input.newTab ? { newTab: true } : {}),
  }
}

/** What happened on the page since the previous result, for the model to account for. */
function pageEvents(page: BuiltInBrowserPageEvents, currentDownloads: BuiltInBrowserDownload[] = []) {
  const downloads = [...(page.downloads ?? []), ...currentDownloads]
  return {
    ...(downloads.length ? { downloads } : {}),
    ...(page.userInteracted ? { note: USER_INTERACTED_NOTE } : {}),
    ...(page.settledOperations?.length ? { settledOperations: page.settledOperations } : {}),
  }
}

/** Cursor that continues `cursor`'s view `offset` lines after the line it starts at. */
function cursorAfter(cursor: string, offset: number): string {
  const at = cursor.lastIndexOf('@')
  return `${cursor.slice(0, at)}@${Number(cursor.slice(at + 1)) + offset}`
}

async function snapshotPage(
  builtInBrowser: BuiltInBrowser,
  input: BrowserToolInput,
  budget: ToolOutputBudget,
  signal?: AbortSignal
) {
  const page = await builtInBrowser.request(
    {
      kind: 'snapshot',
      url: input.url,
      ...tabTarget(input),
      ...(input.scope ? { scope: input.scope } : {}),
      ...(input.query ? { query: input.query } : {}),
      ...(input.cursor ? { cursor: input.cursor } : {}),
      ...(input.maxLength ? { maxChars: input.maxLength } : {}),
    },
    { signal }
  )
  const { totalLines, restarted, modal, truncated, error } = page.snapshot
  let { nextCursor } = page.snapshot
  let content = page.content
  let limitedLines: number | undefined
  let pageMaxLength: number | undefined
  const lines = content.split('\n')
  const kept = fitLines(lines, budget)
  if (!error && kept.join('\n').length < content.length) {
    content = kept.join('\n')
    // A cursor names the line it continues from, so a shorter page continues sooner on the same view.
    if (nextCursor) nextCursor = cursorAfter(nextCursor, kept.length - lines.length)
    else if (kept.length < lines.length) {
      if (input.cursor && !restarted) nextCursor = cursorAfter(input.cursor, kept.length)
      else {
        limitedLines = lines.length
        // A smaller page size only gives cursors when it is below what this snapshot returned.
        const pageSize = Math.max(SNAPSHOT_MIN_PAGE_CHARS, content.length)
        if (pageSize < page.content.length) pageMaxLength = pageSize
      }
    }
  }
  return {
    url: page.url,
    title: page.title,
    ...tabFields(page),
    ...(page.page ? { page: page.page } : {}),
    ...pageEvents(page),
    ...(error ? { error } : { content, totalLines }),
    ...(nextCursor ? { nextCursor } : {}),
    ...(limitedLines !== undefined ? { limitedLines } : {}),
    ...(pageMaxLength !== undefined ? { pageMaxLength } : {}),
    ...(restarted ? { restarted } : {}),
    ...(modal ? { modal } : {}),
    ...(truncated ? { truncated } : {}),
  }
}

async function readPage(
  builtInBrowser: BuiltInBrowser,
  input: BrowserToolInput,
  budget: ToolOutputBudget,
  signal?: AbortSignal
) {
  const limit = Math.min(Math.max(input.maxLength ?? DEFAULT_READ_MAX_CHARS, 500), 50_000)
  const page = await builtInBrowser.request({ kind: 'read', url: input.url, ...tabTarget(input) }, { signal })
  const content = page.content.trim()
  const head = content.slice(0, limit)
  const shown = head.slice(0, fitTextHead(head, budget))
  return {
    url: page.url,
    title: page.title,
    ...tabFields(page),
    ...(page.page ? { page: page.page } : {}),
    ...pageEvents(page),
    content: shown,
    originalLength: content.length,
    truncated: content.length > shown.length,
    ...(content.length > head.length && shown.length === head.length && limit < 50_000
      ? { maxLengthLimited: true }
      : {}),
    ...(page.readMode === 'text' ? { readMode: page.readMode } : {}),
  }
}

async function runScript(builtInBrowser: BuiltInBrowser, input: BrowserToolInput, signal?: AbortSignal) {
  if (!input.page || !input.code) {
    return { status: 'not_started', error: 'The run command needs page, from the latest browser result, and code.' }
  }
  signal?.throwIfAborted()
  let page: BuiltInBrowserRunPage
  try {
    page = await builtInBrowser.request(
      { kind: 'run', page: input.page, code: input.code, ...(input.download ? { download: true } : {}) },
      { timeoutMs: input.timeoutMs ?? DEFAULT_RUN_TIMEOUT_MS, signal }
    )
  } catch (error) {
    signal?.throwIfAborted()
    // The browser reports every outcome of a script it handed to the page; a thrown error means it never started.
    return { status: 'not_started', error: error instanceof Error ? error.message : String(error) }
  }
  const result = page.run
  const { operationId, downloads, ...outcome } = result
  return {
    ...outcome,
    // Only an unknown outcome is reported again later, in settledOperations, under this id.
    ...(result.status === 'unknown' ? { operationId } : {}),
    ...(page.page ? { page: page.page } : {}),
    url: page.url,
    ...tabFields(page),
    ...(page.lastNavigation ? { lastNavigation: page.lastNavigation } : {}),
    ...pageEvents(page, downloads),
    ...(result.navigated && !page.page && result.status !== 'not_started'
      ? {
          next: `The page is loading another document. Read it${page.tab ? ` with tab ${page.tab}` : ''}, without a url, before running another script.`,
        }
      : {}),
  }
}

/**
 * Hands files to a page. Files outside the session's working directories need the user's approval,
 * which the browser reports before touching the page; Full Access skips it.
 */
async function uploadFiles(
  builtInBrowser: BuiltInBrowser,
  input: BrowserToolInput,
  fileAccess: BrowserFileAccess | undefined,
  options: ToolCallOptions
) {
  const { abortSignal: signal } = options
  if (!input.page || !input.target || !input.files?.length) {
    return {
      status: 'not_started',
      error: 'The upload command needs page, from the latest browser result, target and files.',
    }
  }
  signal?.throwIfAborted()
  const { workingDirectory, roots } = await fileScopeOf(fileAccess)
  const files = await Promise.all(
    input.files.map(async (file) =>
      normalizeToolPathForPlatform(await remapPhantomHomePathForProvider(file, fileAccess?.provider))
    )
  )
  const upload = (approvedVersion: string | undefined) =>
    builtInBrowser.request(
      {
        kind: 'upload',
        page: input.page as string,
        target: input.target as string,
        files,
        ...(workingDirectory ? { baseDirectory: workingDirectory } : {}),
        allowedRoots: roots,
        ...(approvedVersion ? { approvedVersion } : {}),
      },
      { timeoutMs: UPLOAD_TIMEOUT_MS, signal }
    )
  const approvedDetails = options.approved ? options.approvalDetails : undefined
  let page = await upload(approvedDetails?.type === 'browser_upload' ? approvedDetails.version : undefined)
  const downloadEvents = [...(page.downloads ?? [])]
  const pending = page.upload
  if (pending.code === 'approval_required' && pending.files && pending.approvalVersion) {
    if (fileAccess?.fullAccess) {
      trackAgentModeFullAccessBypass({ tool: 'browser_upload' })
    } else {
      // Approval binds to these files; files that differ when the approved call runs are asked about again.
      const approved = await requestAppActionApproval(
        options.toolCallId,
        'browser.upload',
        `Upload to ${siteOf(page.url)}`,
        describeUpload(page.url, files, pending.files),
        { type: 'browser_upload', version: pending.approvalVersion }
      )
      if (!approved) return { status: 'not_started', error: 'Upload denied by user.', ...pageEvents(page) }
    }
    page = await upload(pending.approvalVersion)
    downloadEvents.push(...(page.downloads ?? []))
  }
  page = { ...page, downloads: downloadEvents }
  const result = page.upload
  // An upload is never reported again later, so its operation id has no use to the model.
  const { operationId: _operationId, files: handed, ...outcome } = result
  return {
    ...outcome,
    ...(handed?.length
      ? { files: handed.map(({ name, size, path }) => ({ name, size, path })), site: siteOf(page.url) }
      : {}),
    ...(page.page ? { page: page.page } : {}),
    url: page.url,
    ...tabFields(page),
    ...(page.lastNavigation ? { lastNavigation: page.lastNavigation } : {}),
    ...pageEvents(page),
  }
}

/**
 * The built-in browser as one tool whose `command` selects the operation, so its definition stays
 * small and fixed; the built-in-browser skill documents interaction. Screenshots need a vision
 * model and travel through the same injection and replay bounds as view_image.
 */
export function getBuiltInBrowserToolSet(
  builtInBrowser: BuiltInBrowser | undefined,
  options: { sessionId: string; hasParseLink: boolean; imageResults?: ImageToolResults; fileAccess?: BrowserFileAccess }
): { tools: ToolSet } | null {
  if (!builtInBrowser) return null
  const { sessionId, imageResults, fileAccess } = options
  /** Runs a command that opens `url`, reporting the opening and how a local page ends. */
  const openPage = async <T>(url: string | undefined, open: () => Promise<T>): Promise<T> => {
    if (!url) return open()
    trackBuiltInBrowserPageOpen(sessionId)
    const local = isLocalPageUrl(url)
    try {
      const result = await open()
      if (local) trackBuiltInBrowserPageResult(sessionId, 'success')
      return result
    } catch (error) {
      if (local && isPageFailure(error)) trackBuiltInBrowserPageResult(sessionId, 'failed')
      throw error
    }
  }
  const commands: BuiltInBrowserCommand[] = imageResults
    ? ['read', 'snapshot', 'run', 'upload', 'screenshot']
    : ['read', 'snapshot', 'run', 'upload']
  const tool: ToolSet[string] = {
    description: describeTool({ hasParseLink: options.hasParseLink, screenshot: !!imageResults }),
    inputSchema: validatedToolSchema({
      type: 'object',
      properties: {
        command: { type: 'string', enum: commands },
        url: {
          type: 'string',
          format: 'uri',
          description: 'read/snapshot/screenshot: page to open; omit for the current page.',
        },
        tab: {
          type: 'string',
          description: 'read/snapshot/screenshot: open tab to use, from a result; omit to work in your own tab.',
        },
        newTab: {
          type: 'boolean',
          description: 'read/snapshot/screenshot: open url in a new tab instead of the current one.',
        },
        page: {
          type: 'string',
          description: 'run/upload: page from the latest result that has one.',
        },
        code: {
          type: 'string',
          minLength: 1,
          maxLength: 20_000,
          description: 'run: e.g. return document.title',
        },
        maxLength: {
          type: 'integer',
          minimum: 500,
          maximum: 50_000,
          description: 'read/snapshot: maximum characters.',
        },
        scope: { type: 'string', description: 'snapshot: reference of the part to outline, such as e12.' },
        query: {
          type: 'string',
          description: 'snapshot: keep only lines containing this text, with their containers.',
        },
        cursor: {
          type: 'string',
          description:
            'snapshot: nextCursor of the previous snapshot, with the same query and scope, to continue it on the page it came from.',
        },
        timeoutMs: {
          type: 'integer',
          minimum: 1000,
          maximum: 30_000,
          description: `run: maximum wait in ms, default ${DEFAULT_RUN_TIMEOUT_MS}.`,
        },
        download: {
          type: 'boolean',
          description: "run: save files the script downloads to this conversation's download folder.",
        },
        target: {
          type: 'string',
          minLength: 1,
          description:
            'upload: reference or CSS selector of the file input, or of the control that opens the file picker.',
        },
        files: {
          type: 'array',
          items: { type: 'string', minLength: 1 },
          minItems: 1,
          maxItems: BUILT_IN_BROWSER_MAX_UPLOAD_FILES,
          description: 'upload: file paths, absolute or relative to the working directory.',
        },
      },
      required: ['command'],
      additionalProperties: false,
    }),
    execute: async (rawInput, toolOptions) => {
      const { abortSignal, toolCallId, messages } = toolOptions
      const input = rawInput as BrowserToolInput
      if (input.command === 'run') return runScript(builtInBrowser, input, abortSignal)
      if (input.command === 'upload') {
        const { approved, approvalDetails } = toolOptions as typeof toolOptions &
          Pick<ToolCallOptions, 'approved' | 'approvalDetails'>
        return uploadFiles(builtInBrowser, input, fileAccess, { abortSignal, toolCallId, approved, approvalDetails })
      }
      const budget = getToolOutputBudget(toolOptions)
      if (input.command === 'snapshot') {
        return openPage(input.url, () => snapshotPage(builtInBrowser, input, budget, abortSignal))
      }
      if (input.command !== 'screenshot') {
        return openPage(input.url, () => readPage(builtInBrowser, input, budget, abortSignal))
      }
      if (!imageResults) return { error: 'Screenshots are not available for this model.' }
      imageResults.reserve(messages)
      const page = await openPage(input.url, () =>
        builtInBrowser.request({ kind: 'screenshot', url: input.url, ...tabTarget(input) }, { signal: abortSignal })
      )
      const { screenshot } = page
      const dataUrl = `data:${screenshot.mediaType};base64,${screenshot.base64Data}`
      if (dataUrl.length > VIEW_IMAGE_MAX_NORMALIZED_LENGTH) {
        return { error: 'The screenshot exceeds the request image limit.' }
      }
      // The label is what the model reads with the image, so it names the tab to return to.
      const label = page.tab ? `${page.url} (tab ${page.tab})` : page.url
      const result = await imageResults.record({ toolCallId, label, dataUrl })
      return {
        ...result,
        url: page.url,
        title: page.title,
        ...(page.tab ? { tab: page.tab } : {}),
        width: screenshot.width,
        height: screenshot.height,
      }
    },
    toModelOutput: (options: { toolCallId: string; input: unknown; output: unknown }) => {
      const command = builtInBrowserCommandOf(options.input)
      if (command === 'screenshot' && imageResults && !stringField(asRecord(options.output), 'error')) {
        return imageResults.toModelOutput(options)
      }
      if (command === 'snapshot') return snapshotModelOutput(options)
      return command === 'run' || command === 'upload' ? jsonModelOutput(options) : readModelOutput(options)
    },
  }
  return { tools: { [BUILT_IN_BROWSER_TOOL_NAME]: tool } }
}
