import type { Message } from '@shared/types'
import { z } from 'zod'

export const taskActions = new Set([
  'create_scheduled_task',
  'update_scheduled_task',
  'pause_scheduled_task',
  'delete_scheduled_task',
])

const reference = z.object({ taskId: z.string().uuid() })
const action = reference.extend({
  status: z.enum(['created', 'existing', 'updated', 'paused', 'resumed', 'deleted', 'canceled']),
})
const listing = z.object({ tasks: z.array(reference) })

export function taskReferences(message: Message) {
  const actions = new Map<string, z.infer<typeof action>['status']>()
  const listed = new Set<string>()
  if (message.role === 'assistant') {
    for (const part of message.contentParts) {
      if (part.type !== 'tool-call' || part.state !== 'result') continue
      if (part.toolName === 'list_scheduled_tasks') {
        const list = listing.safeParse(part.result)
        if (list.success) for (const item of list.data.tasks) listed.add(item.taskId)
      } else if (taskActions.has(part.toolName)) {
        const result = action.safeParse(part.result)
        if (result.success) actions.set(result.data.taskId, result.data.status)
      }
    }
  }
  return { actions, listed }
}

export function taskContext(messages: Message[]) {
  const known = new Set<string>()
  let recent: string[] | undefined
  for (let i = messages.length - 1; i >= 0; i--) {
    const { actions, listed } = taskReferences(messages[i])
    for (const id of actions.keys()) known.add(id)
    for (const id of listed) known.add(id)
    if (!recent && (actions.size || listed.size)) {
      recent = actions.size ? [...actions.keys()].filter((id) => actions.get(id) !== 'deleted') : [...listed]
    }
  }
  return { known, recent: recent ?? [] }
}
