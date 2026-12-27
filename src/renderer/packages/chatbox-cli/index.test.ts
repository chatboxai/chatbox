import { abortError } from '@chatbox/core/utils/abort'
import { describe, expect, it, vi } from 'vitest'

const accountStatus = vi.hoisted(() => vi.fn())

vi.mock('./account', () => ({
  accountCommands: [{ path: ['account', 'status'], description: '', usage: '', execute: accountStatus }],
}))

import { executeChatboxCli } from './index'

describe('executeChatboxCli cancellation', () => {
  it.each([
    ['a DOMException AbortError', () => new DOMException('Aborted', 'AbortError')],
    ['an Error named AbortError', () => abortError(undefined)],
  ])('propagates %s instead of reporting a failed command', async (_label, createError) => {
    const error = createError()
    accountStatus.mockRejectedValueOnce(error)

    await expect(executeChatboxCli({ command: 'account status' }, { toolCallId: 'call-1' })).rejects.toBe(error)
  })

  it('reports other command errors as a failed result', async () => {
    accountStatus.mockRejectedValueOnce(new Error('network down'))

    await expect(executeChatboxCli({ command: 'account status' }, { toolCallId: 'call-1' })).resolves.toMatchObject({
      ok: false,
      error: 'network down',
    })
  })
})
