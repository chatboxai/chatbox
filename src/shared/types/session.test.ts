import { describe, expect, it } from 'vitest'
import { MessageSchema, SessionHeaderSchema } from './session'

describe('SessionHeaderSchema', () => {
  it('keeps a session assistant name and reads sessions saved without one', () => {
    expect(SessionHeaderSchema.parse({ id: 's1', name: 'Moving', assistantName: 'Mover' }).assistantName).toBe('Mover')
    const legacy = SessionHeaderSchema.parse({ id: 's1', name: 'Moving', assistantAvatarKey: 'avatar' })
    expect(legacy).toEqual({ id: 's1', name: 'Moving', assistantAvatarKey: 'avatar' })
  })
})

describe('MessageSchema feedback', () => {
  const message = { id: 'm1', role: 'assistant', contentParts: [{ type: 'text', text: 'hi' }] }

  it('keeps a saved rating and reads messages saved without one', () => {
    expect(MessageSchema.parse({ ...message, feedback: 'dislike' }).feedback).toBe('dislike')
    expect(MessageSchema.parse(message)).not.toHaveProperty('feedback')
  })

  it('drops an unknown rating without rejecting the message', () => {
    const parsed = MessageSchema.parse({ ...message, feedback: 'neutral' })
    expect(parsed.id).toBe('m1')
    expect(parsed.feedback).toBeUndefined()
  })
})
