import { z } from 'zod'
import { asRecord, numberField, stringField } from './model-output'

// Unknown or malformed fields must survive replay as JSON instead of being silently dropped.
const successfulCommandResult = z.strictObject({
  success: z.literal(true),
  exitCode: z.literal(0),
  stdout: z.string(),
  stderr: z.string(),
  cwd: z.string(),
  sandboxed: z.boolean(),
  sandboxDenied: z.literal(false).optional(),
  retryAvailable: z.literal(false).optional(),
  cancelled: z.literal(false).optional(),
  outputFile: z.string().optional(),
  escalationIgnored: z.enum(['full_access', 'no_matching_failure']).optional(),
})

export function isSuccessfulRunCommandResult(output: unknown): boolean {
  return successfulCommandResult.safeParse(output).success
}

export function formatRunCommandOutput(output: unknown): string {
  const record = asRecord(output)
  const stdout = stringField(record, 'stdout') ?? ''
  const stderr = stringField(record, 'stderr') ?? ''
  const cwd = stringField(record, 'cwd')
  const retryAvailable = record?.retryAvailable === true
  const outputFile = stringField(record, 'outputFile')
  const exitCode = numberField(record, 'exitCode')
  const sandboxDenied = record?.sandboxDenied === true
  const escalationIgnoredReason = stringField(record, 'escalationIgnored')
  const sections = [`Exit code: ${exitCode ?? 'unknown'}`]
  if (cwd) sections.push(`Working directory: ${cwd}`)
  if (stdout) sections.push(`Stdout:\n${stdout}`)
  if (stderr) sections.push(`Stderr:\n${stderr}`)
  if (!stdout && !stderr) sections.push('(no output)')
  if (outputFile) sections.push(`Output capture: ${outputFile}`)
  if (sandboxDenied) {
    sections.push('Sandbox signal: the command may have been blocked by the file sandbox.')
  }
  if (escalationIgnoredReason === 'full_access') {
    sections.push(
      'Host retry fields were ignored: this session has Full Access, so the command ran directly on the host and no sandbox failure was available to escalate.'
    )
  } else if (escalationIgnoredReason === 'no_matching_failure') {
    sections.push(
      'Host retry fields were ignored because no matching sandbox failure was available. This call followed the normal sandbox-first or approval path.'
    )
  }
  if (retryAvailable) {
    sections.push(
      'The command failed in the sandbox. If host access is genuinely required, retry this exact command, workdir, and shell once with sandbox_permissions="danger-full-access" and a one-sentence justification. The harness binds the matching one-time failure internally; do not invent or pass a retry reference. Do not escalate ordinary command errors.'
    )
  }
  return sections.join('\n\n')
}
