import type { SandboxProvider } from '@shared/sandbox-provider'
import { convertToModelMessages } from '@shared/services/model-message-converter'
import type { CommandApprovalMode } from '@shared/types/command-execution'
import { MessageSchema } from '@shared/types/session'
import { asSchema } from 'ai'
import { beforeEach, describe, expect, test, vi } from 'vitest'

const {
  cancelUserExecMock,
  resolveCommandRetryMock,
  resolveUserExecCwdMock,
  sandboxKillMock,
  trackFullAccessBypassMock,
  userExecMock,
} = vi.hoisted(() => ({
  cancelUserExecMock: vi.fn(),
  resolveCommandRetryMock: vi.fn(),
  resolveUserExecCwdMock: vi.fn(),
  sandboxKillMock: vi.fn(),
  trackFullAccessBypassMock: vi.fn(),
  userExecMock: vi.fn(),
}))

vi.mock('@/analytics/agent-mode', () => ({
  trackAgentModeFullAccessBypass: trackFullAccessBypassMock,
}))

vi.mock('@/platform', () => ({
  default: { sandboxKill: sandboxKillMock },
}))

vi.mock('@/packages/skills/controller', () => ({
  skillsController: {
    cancelUserExec: cancelUserExecMock,
    resolveCommandRetry: resolveCommandRetryMock,
    resolveUserExecCwd: resolveUserExecCwdMock,
    userExec: userExecMock,
  },
}))

import { textTokenCounter } from '@chatbox/core/generation'
import { attachToolOutputBudget, DEFAULT_TOOL_OUTPUT_BUDGET } from '@chatbox/core/generation/tool-output-budget'
import { buildRunCommandTool } from './run-command'

async function toModelOutput(tool: unknown, output: unknown) {
  const mapper = tool as {
    toModelOutput: (options: { toolCallId: string; input: unknown; output: unknown }) => Promise<unknown> | unknown
  }
  return await mapper.toModelOutput({ toolCallId: 'tool-call-id', input: {}, output })
}

function createProvider(runCommand: SandboxProvider['runCommand']): SandboxProvider {
  return {
    runCommand,
    getStatus: vi.fn().mockResolvedValue({ initialized: true, workingDirectory: '/sandbox/session-1' }),
    getAcceptedExtraWritableDirs: vi.fn().mockReturnValue(['/workspace/project']),
    copyFileIn: vi.fn().mockResolvedValue({
      success: true,
      sandboxPath: '/sandbox/session-1/.chatbox-command-output-tool-large.txt',
    }),
  } as unknown as SandboxProvider
}

beforeEach(() => {
  vi.clearAllMocks()
  resolveCommandRetryMock.mockResolvedValue({ valid: true, retryOf: 'tool-failed' })
  resolveUserExecCwdMock.mockImplementation(({ cwd, baseCwd }: { cwd?: string; baseCwd?: string }) => {
    if (!cwd) return baseCwd ?? '/home/user'
    if (cwd.startsWith('/') || /^[A-Za-z]:[\\/]/.test(cwd)) return cwd
    return `${baseCwd ?? '/home/user'}/${cwd}`
  })
  userExecMock.mockResolvedValue({ success: true, exitCode: 0, stdout: 'host ok', stderr: '' })
})

describe('run_command', () => {
  test.each(['first\nsecond\n', 'ok', ''])(
    'replays the live text unchanged after a follow-up and reload (%j)',
    async (stdout) => {
      const { tool } = buildRunCommandTool({
        sessionId: 'session-1',
        platform: 'linux',
        workingDirectories: ['/workspace'],
        approvalMode: 'always_ask',
        requestSmartApproval: vi.fn(),
      })
      const result = { success: true, exitCode: 0, stdout, stderr: '', cwd: '/workspace', sandboxed: true }
      const live = await toModelOutput(tool, result)
      expect(live).toEqual({
        type: 'text',
        value: `Exit code: 0\n\nWorking directory: /workspace\n\n${stdout ? `Stdout:\n${stdout}` : '(no output)'}`,
      })
      const message = MessageSchema.parse({
        id: 'a1',
        role: 'assistant',
        contentParts: [
          {
            type: 'tool-call',
            state: 'result',
            toolName: 'run_command',
            toolCallId: 'call-1',
            args: { command: 'pwd' },
            result,
          },
          { type: 'text', text: 'Done' },
        ],
      })
      for (const turn of [message, MessageSchema.parse(JSON.parse(JSON.stringify(message)))]) {
        const replay = await convertToModelMessages(
          [turn, { id: 'u2', role: 'user', contentParts: [{ type: 'text', text: 'continue' }] }],
          async () => null
        )
        expect(replay.find((entry) => entry.role === 'tool')?.content[0]).toMatchObject({
          toolCallId: 'call-1',
          output: live,
        })
      }
      expect(userExecMock).not.toHaveBeenCalled()
    }
  )

  test('runs sandbox-first without asking and advertises only a recorded failure', async () => {
    const requestSmartApproval = vi.fn()
    const provider = createProvider(
      vi.fn().mockResolvedValue({
        exitCode: 1,
        stdout: '',
        stderr: 'operation not permitted',
        cwd: '/workspace/project/packages/app',
        retryOf: 'sandbox-retry-failed',
        sandbox: { denied: true, confidence: 'heuristic' },
      })
    )
    const { tool } = buildRunCommandTool({
      sessionId: 'session-1',
      platform: 'darwin',
      provider,
      ensureSandbox: vi.fn().mockResolvedValue({ success: true }),
      workingDirectories: ['/workspace/project'],
      approvalMode: 'smart',
      requestSmartApproval,
    })
    if (!tool.execute) throw new Error('run_command execute missing')

    const result = await tool.execute({ command: 'git status', workdir: 'packages/app' }, {
      toolCallId: 'tool-failed',
      messages: [],
    } as never)
    expect(result).toMatchObject({
      success: false,
      sandboxed: true,
      sandboxDenied: true,
      retryAvailable: true,
      cwd: '/workspace/project/packages/app',
    })
    expect(result).not.toHaveProperty('retryOf')
    await expect(toModelOutput(tool, result)).resolves.toEqual({
      type: 'text',
      value: expect.stringContaining('sandbox_permissions="danger-full-access"'),
    })
    await expect(toModelOutput(tool, result)).resolves.toEqual({
      type: 'text',
      value: expect.not.stringContaining('retry_of'),
    })
    expect(requestSmartApproval).not.toHaveBeenCalled()
    expect(userExecMock).not.toHaveBeenCalled()
  })

  test('does not advertise escalation for a rejected workdir or other unrecorded failure', async () => {
    const provider = createProvider(
      vi.fn().mockResolvedValue({ exitCode: 1, stdout: '', stderr: 'Working directory is not authorized' })
    )
    const { tool } = buildRunCommandTool({
      sessionId: 'session-1',
      platform: 'linux',
      provider,
      ensureSandbox: vi.fn().mockResolvedValue({ success: true }),
      workingDirectories: ['/workspace/project'],
      approvalMode: 'smart',
      requestSmartApproval: vi.fn(),
    })
    if (!tool.execute) throw new Error('run_command execute missing')

    const result = await tool.execute({ command: 'git status', workdir: '/outside' }, {
      toolCallId: 'tool-unrecorded',
      messages: [],
    } as never)
    expect(result).not.toHaveProperty('retryOf')
  })

  test('ignores host retry fields without a matching failure and runs the command in the sandbox first', async () => {
    resolveCommandRetryMock.mockResolvedValueOnce({
      valid: false,
      error: 'No matching sandbox failure is available.',
    })
    const runCommand = vi.fn().mockResolvedValue({
      exitCode: 1,
      stdout: '',
      stderr: 'operation not permitted',
      cwd: '/workspace/project',
      retryOf: 'sandbox-retry-after-premature-escalation',
      sandbox: { denied: true, confidence: 'heuristic' },
    })
    const { tool } = buildRunCommandTool({
      sessionId: 'session-1',
      platform: 'darwin',
      provider: createProvider(runCommand),
      ensureSandbox: vi.fn().mockResolvedValue({ success: true }),
      workingDirectories: ['/workspace/project'],
      approvalMode: 'smart',
      requestSmartApproval: vi.fn(),
    })
    if (!tool.execute) throw new Error('run_command execute missing')

    const result = await tool.execute(
      {
        command: 'gh pr view 1077',
        sandbox_permissions: 'danger-full-access',
        justification: 'GitHub authentication is only available on the host.',
      },
      { toolCallId: 'tool-premature-escalation', messages: [] } as never
    )

    expect(runCommand).toHaveBeenCalledWith(
      expect.objectContaining({ command: 'gh pr view 1077', toolCallId: 'tool-premature-escalation' })
    )
    expect(result).toMatchObject({
      success: false,
      sandboxed: true,
      retryAvailable: true,
      escalationIgnored: 'no_matching_failure',
    })
    await expect(toModelOutput(tool, result)).resolves.toEqual({
      type: 'text',
      value: expect.stringContaining(
        'Host retry fields were ignored because no matching sandbox failure was available.'
      ),
    })
    expect(resolveCommandRetryMock).toHaveBeenCalledWith({
      sessionId: 'session-1',
      command: 'gh pr view 1077',
      cwd: '/workspace/project',
      shell: 'bash',
    })
    expect(userExecMock).not.toHaveBeenCalled()
  })

  test('rejects incomplete model-facing host retry fields', async () => {
    const runCommand = vi.fn()
    const { tool } = buildRunCommandTool({
      sessionId: 'session-1',
      platform: 'darwin',
      provider: createProvider(runCommand),
      ensureSandbox: vi.fn().mockResolvedValue({ success: true }),
      workingDirectories: ['/workspace/project'],
      approvalMode: 'smart',
      requestSmartApproval: vi.fn(),
    })
    if (!tool.execute) throw new Error('run_command execute missing')

    await expect(
      tool.execute({ command: 'gh pr view 1077', sandbox_permissions: 'danger-full-access' }, {
        toolCallId: 'tool-incomplete-retry',
        messages: [],
      } as never)
    ).rejects.toThrow('sandbox_permissions and justification must be provided together for a host retry')
    expect(runCommand).not.toHaveBeenCalled()
    expect(resolveCommandRetryMock).not.toHaveBeenCalled()
    expect(userExecMock).not.toHaveBeenCalled()
  })

  test('uses the normal host approval path when lazy sandbox setup fails', async () => {
    const requestSmartApproval = vi.fn().mockResolvedValue('ai')
    const runCommand = vi.fn()
    userExecMock.mockResolvedValueOnce({
      success: true,
      exitCode: 0,
      stdout: 'host ok',
      stderr: '',
      cwd: '/workspace/project/packages/app',
    })
    const { tool } = buildRunCommandTool({
      sessionId: 'session-1',
      platform: 'darwin',
      provider: createProvider(runCommand),
      ensureSandbox: vi.fn().mockResolvedValue({ success: false, error: 'runtime failed to start' }),
      workingDirectories: ['/workspace/project'],
      approvalMode: 'smart',
      requestSmartApproval,
    })
    if (!tool.execute) throw new Error('run_command execute missing')

    await expect(
      tool.execute({ command: 'git status', workdir: 'packages/app' }, {
        toolCallId: 'tool-setup-failure',
        messages: [],
      } as never)
    ).resolves.toMatchObject({
      success: true,
      sandboxed: false,
      stdout: 'host ok',
      cwd: '/workspace/project/packages/app',
    })
    expect(runCommand).not.toHaveBeenCalled()
    expect(requestSmartApproval).toHaveBeenCalledWith(
      'tool-setup-failure',
      'git status',
      undefined,
      '/workspace/project/packages/app'
    )
    expect(userExecMock).toHaveBeenCalledWith(
      'git status',
      expect.objectContaining({
        cwd: '/workspace/project/packages/app',
        baseCwd: '/workspace/project',
        approvalSource: 'ai',
        toolCallId: 'tool-setup-failure',
        injectBundledNode: true,
      })
    )
  })

  test('pauses for user approval when lazy sandbox setup fails in always-ask mode', async () => {
    const requestSmartApproval = vi.fn()
    const { tool } = buildRunCommandTool({
      sessionId: 'session-1',
      platform: 'linux',
      provider: createProvider(vi.fn()),
      ensureSandbox: vi.fn().mockRejectedValue(new Error('runtime failed to start')),
      workingDirectories: ['/workspace/project'],
      approvalMode: 'always_ask',
      requestSmartApproval,
    })
    if (!tool.execute) throw new Error('run_command execute missing')

    await expect(
      tool.execute({ command: 'git status', workdir: 'packages/app' }, {
        toolCallId: 'tool-setup-user-approval',
        messages: [],
      } as never)
    ).rejects.toMatchObject({
      name: 'UserExecApprovalPausedError',
      toolCallId: 'tool-setup-user-approval',
      workdir: '/workspace/project/packages/app',
    })
    expect(requestSmartApproval).not.toHaveBeenCalled()
    expect(userExecMock).not.toHaveBeenCalled()
  })

  test('re-prompts when the resumed approval was issued for another workdir', async () => {
    const { tool } = buildRunCommandTool({
      sessionId: 'session-1',
      platform: 'linux',
      provider: createProvider(vi.fn()),
      ensureSandbox: vi.fn().mockResolvedValue({ success: false }),
      workingDirectories: ['/workspace/new'],
      approvalMode: 'always_ask',
      requestSmartApproval: vi.fn(),
    })
    if (!tool.execute) throw new Error('run_command execute missing')

    await expect(
      tool.execute({ command: 'rm relative-file' }, {
        toolCallId: 'tool-changed-workdir',
        messages: [],
        approved: true,
        approvalWorkdir: '/workspace/old',
      } as never)
    ).rejects.toMatchObject({
      name: 'UserExecApprovalPausedError',
      workdir: '/workspace/new',
    })
    expect(userExecMock).not.toHaveBeenCalled()
  })

  test('uses the canonical sandbox cwd for an exact retry after a relative workdir', async () => {
    const provider = createProvider(
      vi.fn().mockResolvedValue({
        exitCode: 1,
        stdout: '',
        stderr: 'operation not permitted',
        cwd: '/workspace/project/packages/app',
        retryOf: 'sandbox-retry-relative-failure',
        sandbox: { denied: true, confidence: 'heuristic' },
      })
    )
    const { tool } = buildRunCommandTool({
      sessionId: 'session-1',
      platform: 'darwin',
      provider,
      ensureSandbox: vi.fn().mockResolvedValue({ success: true }),
      workingDirectories: ['/workspace/project'],
      approvalMode: 'smart',
      requestSmartApproval: vi.fn(),
    })
    if (!tool.execute) throw new Error('run_command execute missing')

    const failed = await tool.execute({ command: 'git status', workdir: 'packages/app' }, {
      toolCallId: 'tool-relative-failure',
      messages: [],
    } as never)
    if (typeof failed !== 'object' || failed === null || !('cwd' in failed) || typeof failed.cwd !== 'string') {
      throw new Error('run_command did not return a canonical cwd')
    }

    resolveCommandRetryMock.mockResolvedValueOnce({ valid: true, retryOf: 'sandbox-retry-relative-failure' })
    await expect(
      tool.execute(
        {
          command: 'git status',
          workdir: failed.cwd,
          sandbox_permissions: 'danger-full-access',
          justification: 'The sandbox denied access to repository metadata.',
        },
        { toolCallId: 'tool-relative-retry', messages: [] } as never
      )
    ).rejects.toMatchObject({ name: 'CommandEscalationApprovalPausedError' })
    expect(resolveCommandRetryMock).toHaveBeenCalledWith({
      sessionId: 'session-1',
      command: 'git status',
      cwd: '/workspace/project/packages/app',
      shell: 'bash',
    })
  })

  test('pauses an exact escalation for explicit one-shot user approval', async () => {
    const { tool } = buildRunCommandTool({
      sessionId: 'session-1',
      platform: 'darwin',
      provider: createProvider(vi.fn()),
      ensureSandbox: vi.fn().mockResolvedValue({ success: true }),
      workingDirectories: ['/workspace/project'],
      approvalMode: 'smart',
      requestSmartApproval: vi.fn(),
    })
    if (!tool.execute) throw new Error('run_command execute missing')
    const input = {
      command: 'git status',
      workdir: '/workspace/project',
      sandbox_permissions: 'danger-full-access' as const,
      justification: 'The sandbox denied access to repository metadata.',
    }

    await expect(tool.execute(input, { toolCallId: 'tool-retry', messages: [] } as never)).rejects.toMatchObject({
      name: 'CommandEscalationApprovalPausedError',
      toolCallId: 'tool-retry',
      retryOf: 'tool-failed',
    })
    expect(resolveCommandRetryMock).toHaveBeenCalledWith({
      sessionId: 'session-1',
      command: 'git status',
      cwd: '/workspace/project',
      shell: 'bash',
    })
    expect(userExecMock).not.toHaveBeenCalled()
  })

  test('executes the approved exact retry once on the host', async () => {
    const { tool } = buildRunCommandTool({
      sessionId: 'session-1',
      platform: 'darwin',
      provider: createProvider(vi.fn()),
      ensureSandbox: vi.fn().mockResolvedValue({ success: true }),
      workingDirectories: ['/workspace/project'],
      approvalMode: 'smart',
      requestSmartApproval: vi.fn(),
    })
    if (!tool.execute) throw new Error('run_command execute missing')

    await expect(
      tool.execute(
        {
          command: 'git status',
          workdir: '/workspace/project',
          sandbox_permissions: 'danger-full-access',
          justification: 'The sandbox denied access to repository metadata.',
        },
        {
          toolCallId: 'tool-retry',
          messages: [],
          approved: true,
          approvalWorkdir: '/workspace/project',
          approvalRetryOf: 'tool-failed',
        } as never
      )
    ).resolves.toMatchObject({ success: true, sandboxed: false, stdout: 'host ok' })
    expect(resolveCommandRetryMock).toHaveBeenCalledWith({
      sessionId: 'session-1',
      retryOf: 'tool-failed',
      command: 'git status',
      cwd: '/workspace/project',
      shell: 'bash',
    })
    expect(userExecMock).toHaveBeenCalledWith('git status', {
      cwd: '/workspace/project',
      timeout: 120_000,
      sessionId: 'session-1',
      toolCallId: 'tool-retry',
      approvalSource: 'user',
      retryOf: 'tool-failed',
      shell: 'bash',
      baseCwd: '/workspace/project',
      injectBundledNode: true,
    })
  })

  test('shortens host output to the head and tail that fit the call budget', async () => {
    const stdout = Array.from({ length: 600 }, (_, index) => `stdout line ${index}`).join('\n')
    userExecMock.mockResolvedValueOnce({
      success: true,
      exitCode: 0,
      stdout,
      stderr: '',
      outputFile: '/tmp/.chatbox-command-output-tool-budget.txt',
    })
    const { tool } = buildRunCommandTool({
      sessionId: 'session-1',
      platform: 'darwin',
      provider: createProvider(vi.fn()),
      ensureSandbox: vi.fn().mockResolvedValue({ success: true }),
      workingDirectories: ['/workspace/project'],
      approvalMode: 'full_access',
      requestSmartApproval: vi.fn(),
    })
    if (!tool.execute) throw new Error('run_command execute missing')
    const countTokens = textTokenCounter('default')
    const budget = { ...DEFAULT_TOOL_OUTPUT_BUDGET, maxTokens: 600, countTokens }

    const result = (await tool.execute(
      { command: 'noisy-command' },
      attachToolOutputBudget({ toolCallId: 'tool-budget', messages: [] }, budget) as never
    )) as { stdout: string; stderr: string; outputFile?: string }

    expect(stdout.length).toBeLessThan(12_000)
    expect(countTokens(result.stdout)).toBeLessThanOrEqual(600)
    expect(result.stdout.startsWith('stdout line 0\n')).toBe(true)
    expect(result.stdout.endsWith('stdout line 599')).toBe(true)
    expect(result.stdout).toContain('[truncated; see full output file]')
    expect(result.outputFile).toBe('/tmp/.chatbox-command-output-tool-budget.txt')
  })

  test('bounds a mixed-density head and tail and says when no output file was kept', async () => {
    const stdout = `${'compiling module ok\n'.repeat(300)}${'构建完成后打印的中文诊断信息。\n'.repeat(300)}`
    userExecMock.mockResolvedValueOnce({ success: true, exitCode: 0, stdout, stderr: '' })
    const { tool } = buildRunCommandTool({
      sessionId: 'session-1',
      platform: 'darwin',
      provider: createProvider(vi.fn()),
      ensureSandbox: vi.fn().mockResolvedValue({ success: true }),
      workingDirectories: ['/workspace/project'],
      approvalMode: 'full_access',
      requestSmartApproval: vi.fn(),
    })
    if (!tool.execute) throw new Error('run_command execute missing')
    const countTokens = textTokenCounter('default')
    const budget = { ...DEFAULT_TOOL_OUTPUT_BUDGET, maxTokens: 1268, countTokens }

    const result = (await tool.execute(
      { command: 'build-and-report' },
      attachToolOutputBudget({ toolCallId: 'tool-mixed', messages: [] }, budget) as never
    )) as { stdout: string; outputFile?: string }

    expect(countTokens(result.stdout)).toBeLessThanOrEqual(1268)
    expect(result.stdout.startsWith('compiling module ok\n')).toBe(true)
    expect(result.stdout.endsWith('中文诊断信息。\n')).toBe(true)
    expect(result.stdout).toContain('no output file was kept, so re-run a narrower command')
    expect(result.outputFile).toBeUndefined()
  })

  test('offloads large host output and returns only a combined inline preview', async () => {
    const stdout = 'stdout-line\n'.repeat(2_000)
    const stderr = 'stderr-line\n'.repeat(2_000)
    userExecMock.mockResolvedValueOnce({
      success: false,
      exitCode: 1,
      stdout,
      stderr,
      outputFile: '/tmp/.chatbox-command-output-tool-large.txt',
    })
    const provider = createProvider(vi.fn())
    const { tool } = buildRunCommandTool({
      sessionId: 'session-1',
      platform: 'darwin',
      provider,
      ensureSandbox: vi.fn().mockResolvedValue({ success: true }),
      workingDirectories: ['/workspace/project'],
      approvalMode: 'full_access',
      requestSmartApproval: vi.fn(),
    })
    if (!tool.execute) throw new Error('run_command execute missing')

    const result = await tool.execute({ command: 'noisy-command' }, {
      toolCallId: 'tool-large',
      messages: [],
    } as never)
    if (
      typeof result !== 'object' ||
      result === null ||
      !('stdout' in result) ||
      typeof result.stdout !== 'string' ||
      !('stderr' in result) ||
      typeof result.stderr !== 'string'
    ) {
      throw new Error('run_command did not return compact text output')
    }

    expect(result.stdout.length + result.stderr.length).toBeLessThanOrEqual(12_000)
    expect(result).toMatchObject({
      success: false,
      outputFile: '/tmp/.chatbox-command-output-tool-large.txt',
    })
    expect(trackFullAccessBypassMock).toHaveBeenCalledWith({ tool: 'run_command' })
    expect(provider.copyFileIn).not.toHaveBeenCalled()
    await expect(toModelOutput(tool, result)).resolves.toEqual({
      type: 'text',
      value: expect.stringContaining('Output capture: /tmp/.chatbox-command-output-tool-large.txt'),
    })
  })

  test('runs directly on the host under full access and reports ignored retry fields', async () => {
    userExecMock.mockResolvedValueOnce({
      success: false,
      exitCode: 1,
      stdout: '',
      stderr: 'ls: /Users/example/Documents: Operation not permitted',
      cwd: '/workspace/project',
    })
    const runCommand = vi.fn()
    const { tool, description } = buildRunCommandTool({
      sessionId: 'session-1',
      platform: 'darwin',
      provider: createProvider(runCommand),
      ensureSandbox: vi.fn().mockResolvedValue({ success: true }),
      workingDirectories: ['/workspace/project'],
      approvalMode: 'full_access',
      requestSmartApproval: vi.fn(),
    })
    if (!tool.execute) throw new Error('run_command execute missing')

    expect(tool.description).toContain('Full Access, so commands run directly on the host')
    expect(tool.description).not.toContain('sandbox first')
    expect(description).toContain('Full Access is enabled: commands run directly on the host without an approval step')
    expect(description).not.toContain('there is no file sandbox')
    expect(description).not.toContain('commands run in the file sandbox first')
    const inputSchema = (await asSchema(tool.inputSchema).jsonSchema) as {
      properties?: Record<string, { description?: string }>
    }
    expect(inputSchema.properties).not.toHaveProperty('sandbox_permissions')
    expect(inputSchema.properties).not.toHaveProperty('justification')

    const result = await tool.execute(
      {
        command: 'ls /Users/example/Documents',
        sandbox_permissions: 'danger-full-access',
        justification: 'The listing is only available on the host.',
      },
      { toolCallId: 'tool-full-access-escalation', messages: [] } as never
    )

    expect(runCommand).not.toHaveBeenCalled()
    expect(resolveCommandRetryMock).not.toHaveBeenCalled()
    expect(userExecMock).toHaveBeenCalledWith('ls /Users/example/Documents', {
      cwd: '/workspace/project',
      timeout: 120_000,
      sessionId: 'session-1',
      toolCallId: 'tool-full-access-escalation',
      approvalSource: 'full_access',
      baseCwd: '/workspace/project',
      injectBundledNode: true,
    })
    expect(result).toMatchObject({ success: false, sandboxed: false, escalationIgnored: 'full_access' })
    expect(result).not.toHaveProperty('retryAvailable')
    await expect(toModelOutput(tool, result)).resolves.toEqual({
      type: 'text',
      value: expect.stringContaining('Host retry fields were ignored: this session has Full Access'),
    })
  })

  test('uses smart approval for Windows host commands', async () => {
    const requestSmartApproval = vi.fn().mockResolvedValue('ai')
    const { tool } = buildRunCommandTool({
      sessionId: 'session-1',
      platform: 'win32',
      workingDirectories: ['C:\\workspace\\project'],
      approvalMode: 'smart',
      requestSmartApproval,
    })
    if (!tool.execute) throw new Error('run_command execute missing')

    await tool.execute({ command: 'Get-ChildItem', shell: 'powershell' }, {
      toolCallId: 'tool-windows',
      messages: [],
    } as never)

    expect(requestSmartApproval).toHaveBeenCalledWith(
      'tool-windows',
      'Get-ChildItem',
      undefined,
      'C:\\workspace\\project'
    )
    expect(userExecMock).toHaveBeenCalledWith(
      'Get-ChildItem',
      expect.objectContaining({
        cwd: 'C:\\workspace\\project',
        baseCwd: 'C:\\workspace\\project',
        approvalSource: 'ai',
        injectBundledNode: true,
      })
    )
  })
})

describe('run_command capability contract', () => {
  const platforms = ['win32', 'darwin', 'linux'] as const
  const approvalModes: CommandApprovalMode[] = ['smart', 'always_ask', 'full_access']
  const capabilities = ['available', 'no-provider', 'no-run-command', 'no-initializer'] as const
  const cases = platforms.flatMap((platform) =>
    approvalModes.flatMap((approvalMode) => capabilities.map((capability) => ({ platform, approvalMode, capability })))
  )

  test.each(cases)(
    '$platform / $approvalMode / $capability advertises only supported execution paths',
    async ({ platform, approvalMode, capability }) => {
      const runCommand = vi.fn().mockResolvedValue({ exitCode: 0, stdout: 'sandbox ok', stderr: '' })
      const requestSmartApproval = vi.fn().mockResolvedValue('ai')
      const { tool, description } = buildRunCommandTool({
        sessionId: 'session-1',
        platform,
        provider:
          capability === 'no-provider'
            ? undefined
            : createProvider(capability === 'no-run-command' ? undefined : runCommand),
        ensureSandbox: capability === 'no-initializer' ? undefined : vi.fn().mockResolvedValue({ success: true }),
        workingDirectories: [platform === 'win32' ? 'C:\\workspace\\project' : '/workspace/project'],
        approvalMode,
        requestSmartApproval,
      })
      const supportsRetry = platform !== 'win32' && approvalMode !== 'full_access' && capability === 'available'
      const schema = asSchema(tool.inputSchema)
      const jsonSchema = await schema.jsonSchema
      const shell = platform === 'win32' ? 'powershell' : 'bash'
      const command = platform === 'win32' ? 'Get-Location' : 'pwd'
      const input = { command, shell }
      expect((await schema.validate?.(input))?.success).toBe(true)
      expect(jsonSchema.properties?.shell).toMatchObject({ enum: [shell] })
      if (platform === 'win32') {
        expect(description).toContain('Bash is unavailable')
        expect(description).toContain('forward slashes, such as C:/Users/name, are valid in PowerShell')
        expect(description).toContain('do not prepend cd or Set-Location')
      } else {
        expect(description).not.toContain('PowerShell syntax')
        expect(description).not.toContain('Set-Location')
      }
      if (supportsRetry) {
        expect(tool.description).toContain('Commands run in the sandbox first')
        expect(description).toContain('Request full host access only after a real failed sandbox call')
        expect(jsonSchema.properties).toHaveProperty('sandbox_permissions')
        expect(jsonSchema.properties).toHaveProperty('justification')
      } else {
        expect(description).not.toContain('commands run in the file sandbox first')
        expect(description).not.toContain('Request full host access only after a real failed sandbox call')
        expect(jsonSchema.properties).not.toHaveProperty('sandbox_permissions')
        expect(jsonSchema.properties).not.toHaveProperty('justification')
        if (approvalMode === 'full_access') {
          expect(tool.description).toContain('Full Access')
          expect(description).toContain('without an approval step')
        } else {
          expect(tool.description).toContain('No OS command sandbox is available in this session')
          expect(description).toContain('No OS command sandbox is available in this session')
          expect(description).toContain('following the session approval policy')
        }
      }
      expect(
        (
          await schema.validate?.({
            ...input,
            sandbox_permissions: 'danger-full-access',
            justification: 'The command needs host access.',
          })
        )?.success
      ).toBe(supportsRetry)

      if (!tool.execute) throw new Error('run_command execute missing')
      const execution = tool.execute(input, { toolCallId: 'tool-capability', messages: [] } as never)
      if (!supportsRetry && approvalMode === 'always_ask') {
        await expect(execution).rejects.toMatchObject({ name: 'UserExecApprovalPausedError' })
        expect(userExecMock).not.toHaveBeenCalled()
        expect(requestSmartApproval).not.toHaveBeenCalled()
      } else {
        await expect(execution).resolves.toMatchObject({ success: true, sandboxed: supportsRetry })
        if (supportsRetry) {
          expect(runCommand).toHaveBeenCalledOnce()
          expect(userExecMock).not.toHaveBeenCalled()
          expect(requestSmartApproval).not.toHaveBeenCalled()
        } else {
          expect(userExecMock).toHaveBeenCalledWith(
            command,
            expect.objectContaining({
              approvalSource: approvalMode === 'full_access' ? 'full_access' : 'ai',
            })
          )
          expect(requestSmartApproval).toHaveBeenCalledTimes(approvalMode === 'full_access' ? 0 : 1)
        }
      }
      if (!supportsRetry) expect(runCommand).not.toHaveBeenCalled()
      expect(resolveCommandRetryMock).not.toHaveBeenCalled()
    }
  )
})

describe('run_command input schema', () => {
  test.each([{ cmd: 'pwd' }, { command: 123 }, { command: 'pwd', timeout: '1000' }])(
    'rejects invalid arguments %j using the command tool schema',
    async (input) => {
      const { tool } = buildRunCommandTool({
        sessionId: 'session-1',
        platform: 'darwin',
        workingDirectories: [],
        approvalMode: 'smart',
        requestSmartApproval: vi.fn(),
      })
      const schema = asSchema(tool.inputSchema)
      expect((await schema.validate?.(input))?.success).toBe(false)
    }
  )
})
