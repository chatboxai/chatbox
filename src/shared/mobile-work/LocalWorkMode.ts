import type { GenerationPreparationRequest } from '@chatbox/core/generation'
import { fitTextHead, getToolOutputBudget } from '@chatbox/core/generation/tool-output-budget'
import type { BlobStoragePort } from '@chatbox/core/ports'
import { sessionFileResources } from '@chatbox/core/session/resource-library'
import { type ToolSet, tool } from 'ai'
import { z } from 'zod'
import { formatLoadSkillOutput } from '../skills/catalog'
import { textToBase64 } from '../utils/base64'
import { throwIfWorkAborted } from './abort'
import { createLocalBuiltinSkillCatalog, getLocalSkillCapability } from './builtin-skills'
import { type LocalWorkCapabilityId, resolveLocalWorkCapabilities } from './capabilities'
import type { WorkDocumentParser } from './document-parser'
import {
  explainQuickJSError,
  QUICKJS_CODE_INPUT,
  QUICKJS_ENVIRONMENT,
  QUICKJS_EXAMPLE,
  QUICKJS_FILES,
} from './execution-contract'
import { buildLocalFilesystemTools } from './filesystem-tools'
import type { MobileExecutionService } from './MobileExecutionService'
import { buildMobileProductInfoTool, type MobileProductInfoHost } from './product-info-tools'
import { isMobileSkillEnabled, type MobileSkillPreferences } from './skill-settings'
import { describeUnplacedLibraryFiles, workspaceInputPath, workspaceLibraryPath } from './workspace-inputs'
import { workspacePath } from './workspace-path'
import type { LocalWorkspacePort, LocalWorkspaceSeedPort } from './workspace-port'

export interface MobileToolGroup {
  id: string
  description: string
  load(): Promise<ToolSet>
}

export interface WorkModeContext {
  skillPreferences?: MobileSkillPreferences
  capabilities?: readonly LocalWorkCapabilityId[]
  sessionId: string
  modelName: string
  modelIdentity?: string
  signal: AbortSignal
}

const loadSkillInput = z.object({ name: z.string().min(1).max(64).describe('The name of the skill to load') }).strict()

export class LocalWorkMode<W extends LocalWorkspacePort> {
  private queues = new Map<string, Promise<unknown>>()
  /** Per session, the paths of library files the last seed could not place, mapped to their names. */
  private unplaced = new Map<string, Map<string, string>>()
  private runOperation<T>(sessionId: string, signal: AbortSignal, operation: () => Promise<T>): Promise<T> {
    if (signal.aborted) return Promise.reject(new Error('Tool execution stopped'))
    const prior = this.queues.get(sessionId) ?? Promise.resolve()
    let started = false
    const result = prior
      .catch(() => undefined)
      .then(() => {
        throwIfWorkAborted(signal)
        started = true
        return operation()
      })
    this.queues.set(sessionId, result)
    void result
      .finally(() => {
        if (this.queues.get(sessionId) === result) this.queues.delete(sessionId)
      })
      .catch(() => undefined)
    return new Promise((resolve, reject) => {
      const abort = () => {
        if (!started) reject(new Error('Tool execution stopped'))
      }
      signal.addEventListener('abort', abort, { once: true })
      void result.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
    })
  }
  constructor(
    readonly workspace: W,
    readonly execution: MobileExecutionService,
    private readonly groups: (context: WorkModeContext) => MobileToolGroup[] = () => [],
    private readonly blobs?: BlobStoragePort,
    private readonly productInfoHost?: () => MobileProductInfoHost,
    private readonly documentParser?: WorkDocumentParser
  ) {}

  /**
   * Seeds the workspace for a generation: attachments of the messages before the target, then the
   * session's files united with the path's, so files outside the window stay available in
   * input/library/ while they fit. Returns an instruction naming the files left out, or ''.
   */
  async seedForGeneration(
    this: LocalWorkMode<W & LocalWorkspaceSeedPort>,
    request: Pick<
      GenerationPreparationRequest<unknown>,
      'messages' | 'targetMessageIndex' | 'history' | 'resources'
    > & {
      session: { id: string }
    },
    blobs: BlobStoragePort
  ): Promise<string> {
    const { seeds } = sessionFileResources(request.resources, request.history)
    const { unplaced } = await this.workspace.seed(
      request.session.id,
      request.messages.slice(0, request.targetMessageIndex),
      blobs,
      seeds
    )
    const paths = new Map<string, string>()
    for (const file of unplaced)
      for (const path of [workspaceInputPath(file), workspaceLibraryPath(file)]) if (path) paths.set(path, file.name)
    if (paths.size) this.unplaced.set(request.session.id, paths)
    else this.unplaced.delete(request.session.id)
    return describeUnplacedLibraryFiles(unplaced)
  }

  /** Rejects a read of a library file the workspace could not hold with the reason. */
  private assertPlaced(sessionId: string, path: string) {
    const name = this.unplaced.get(sessionId)?.get(workspacePath(path))
    if (name !== undefined)
      throw new Error(
        `${name} is not in the workspace because the workspace is full. Ask the user to attach it to a new message.`
      )
  }

  async createTools(context: WorkModeContext, webTools: ToolSet = {}, restoreActive = false) {
    const active = new Set<string>(Object.keys(webTools))
    const enabled = new Set(resolveLocalWorkCapabilities(context.capabilities))
    const groups = this.groups(context).filter((group) => enabled.has(group.id as LocalWorkCapabilityId))
    const catalog = createLocalBuiltinSkillCatalog(
      groups.map((group) => group.id),
      context.skillPreferences
    )
    const availableSkills = await catalog.list()
    const groupTools = new Map<string, string[]>()
    const tools: ToolSet = { ...webTools }
    for (const group of groups) {
      const members = await group.load()
      groupTools.set(group.id, Object.keys(members))
      for (const [name, member] of Object.entries(members)) {
        if (name in tools) throw new Error(`Duplicate work-mode tool: ${name}`)
        tools[name] = {
          ...member,
          execute: member.execute
            ? async (input, options) => {
                throwIfWorkAborted(context.signal)
                if (!active.has(name)) throw new Error('Load the corresponding skill first')
                return member.execute?.(input, options)
              }
            : undefined,
        }
      }
    }
    const baseTools: ToolSet = {
      ...(this.productInfoHost && isMobileSkillEnabled('chatbox-product-info', context.skillPreferences)
        ? { chatbox_cli: buildMobileProductInfoTool(this.productInfoHost(), context.signal, context.sessionId) }
        : {}),
      load_skill: tool({
        description: `Load a built-in skill by name for its full instructions and any related tool definitions in the next step. Loading does not grant OS permissions or read data. Available skills: ${availableSkills.map((skill) => `${skill.name}: ${skill.description}`).join('; ')}`,
        inputSchema: loadSkillInput,
        execute: async (input) => {
          throwIfWorkAborted(context.signal)
          const { name } = loadSkillInput.parse(input)
          const loaded = await catalog.load(name)
          if (!loaded)
            return {
              error: `Skill "${name}" is not enabled or available. Available skills: ${availableSkills.map((skill) => skill.name).join(', ')}.`,
            }
          const capability = getLocalSkillCapability(name)
          if (capability) for (const toolName of groupTools.get(capability) ?? []) active.add(toolName)
          return loaded
        },
        toModelOutput: ({ output }) => {
          const text = formatLoadSkillOutput(output)
          return { type: 'text', value: text.trim() ? text : 'Skill instructions are empty.' }
        },
      }),
      ...buildLocalFilesystemTools(this.workspace, {
        ...context,
        assertReadable: (path) => this.assertPlaced(context.sessionId, path),
      }),
      parse_file: tool({
        description: this.documentParser
          ? 'Extract PDF, DOC/DOCX, XLS/XLSX, or PPT/PPTX content. Tries local parsing for PDF and modern Office files; legacy Office and failed or empty local results require Chatbox AI cloud parsing with user confirmation and available compute points. Returns a text file path and short preview; use read_file for paginated content. No skill is required.'
          : 'Extract DOCX, XLSX, or PPTX content locally. Returns a text file path and short preview; use read_file for paginated content. No skill is required.',
        inputSchema: z.object({ path: z.string() }).strict(),
        execute: async ({ path }, options) => {
          const signal = options.abortSignal ?? context.signal
          throwIfWorkAborted(signal)
          this.assertPlaced(context.sessionId, path)
          const parser = this.documentParser ?? { parse: this.execution.parseDocument.bind(this.execution) }
          const parsed = await parser.parse(path, await this.workspace.readBase64(context.sessionId, path), signal)
          throwIfWorkAborted(signal)
          const outputPath = `parsed/document-${Date.now()}-${Math.random().toString(36).slice(2)}.txt`
          const content = parsed.text + (parsed.truncated ? '\n[Document text truncated at the parsing limit.]' : '')
          await this.workspace.commit(context.sessionId, { [outputPath]: { base64: textToBase64(content) } }, signal)
          return { path: outputPath, preview: parsed.text.slice(0, 512), truncated: parsed.truncated }
        },
      }),
      write_file: tool({
        description:
          'Write a UTF-8 file in the session workspace. Input attachments and delivered files are read-only.',
        inputSchema: z.object({ path: z.string(), content: z.string().max(100_000) }),
        execute: async ({ path, content }, options) => {
          await this.workspace.commit(
            context.sessionId,
            { [path]: { base64: textToBase64(content) } },
            options.abortSignal ?? context.signal
          )
          return { path, success: true }
        },
      }),
      code_execution: tool({
        description: `${QUICKJS_ENVIRONMENT}\n${QUICKJS_FILES}\n${QUICKJS_EXAMPLE}\nLoad the relevant document skill before using docs helpers.`,
        inputSchema: z.object({ code: z.string().max(100_000).describe(QUICKJS_CODE_INPUT) }),
        execute: async ({ code }, options) => {
          const signal = options.abortSignal ?? context.signal
          const files = await this.workspace.snapshot(context.sessionId)
          const result = await this.execution.execute(code, files, signal, undefined, context.skillPreferences)
          throwIfWorkAborted(signal)
          if (!result.error) await this.workspace.commit(context.sessionId, result.files, signal, result.deleted)
          const kept = fitTextHead(result.stdout, getToolOutputBudget(options))
          return {
            stdout:
              kept < result.stdout.length
                ? `${result.stdout.slice(0, kept)}\n[${result.stdout.length - kept} more characters omitted; write large output to a file and read it in parts.]`
                : result.stdout,
            error: explainQuickJSError(result.error),
            exitCode: result.error ? 1 : 0,
            files: result.error ? [] : Object.keys(result.files),
            deleted: result.error ? [] : (result.deleted ?? []),
          }
        },
      }),
      create_download: tool({
        description:
          'Deliver an existing workspace file as a persistent downloadable artifact. Use for final reports, Excel, PPT, and HTML website previews.',
        inputSchema: z.object({ path: z.string() }),
        execute: async ({ path }) => {
          throwIfWorkAborted(context.signal)
          if (!this.blobs) throw new Error('Artifact storage is unavailable')
          const artifact = await this.workspace.deliver(context.sessionId, path)
          artifact.storageKey = `file:work-${Date.now()}-${Math.random().toString(36).slice(2)}:raw`
          await this.blobs.set(
            artifact.storageKey,
            `data:${artifact.mimeType};base64,${await this.workspace.readBase64(context.sessionId, artifact.path)}`
          )
          return { artifacts: [artifact] }
        },
      }),
    }
    for (const name of Object.keys(baseTools)) {
      if (name in tools) throw new Error(`Duplicate work-mode tool: ${name}`)
      active.add(name)
    }
    Object.assign(tools, baseTools)
    for (const [name, value] of Object.entries(tools)) {
      const execute = value.execute
      if (execute)
        tools[name] = {
          ...value,
          execute: (input, options) =>
            this.runOperation(context.sessionId, options.abortSignal ?? context.signal, async () =>
              execute(input, options)
            ),
        }
    }
    if (restoreActive) for (const name of Object.keys(tools)) active.add(name)
    return { tools, active }
  }
}

export const WORK_INSTRUCTIONS = `Work mode uses a local workspace on this device and the user's configured model. ${QUICKJS_ENVIRONMENT} Complete the requested task and verify outputs before reporting success. Use list_files to find attachments. input/library/ holds copies of session files from other turns, threads, or branches while they fit; they may be removed to make room for new attachments. Use parse_file to extract supported document content to a text file, then read_file to inspect it; no skill is required for parsing. The tool description lists supported formats and whether cloud parsing is available. When available, cloud parsing asks the user before uploading the original file to Chatbox AI and consuming compute points. If the user declines or parsing fails, report that the file could not be read; do not retry cloud parsing without a user request. Input files are read-only; write outputs elsewhere in the workspace. Use console.log for concise results. Call load_skill with a listed skill name when the user's task matches its description; full instructions and relevant system tools are loaded on demand. Use create_download to deliver final files. Loading a skill does not authorize reading system data or changing it. Respect the tools' permission flow and report system changes only after success. When execution is interrupted, inspect saved files before retrying.`
