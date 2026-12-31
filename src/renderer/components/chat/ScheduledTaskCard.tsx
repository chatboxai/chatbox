import { Button, Group, Text } from '@mantine/core'
import type { Message } from '@shared/types'
import { IconCalendarTime } from '@tabler/icons-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ScheduleLabel, TaskEditor, taskStatusText } from '@/components/scheduled-tasks/TaskEditor'
import { navigateToDynamicPath } from '@/navigation'
import { useSchedules } from '@/packages/scheduled-tasks/controller'
import { taskReferences } from '@/packages/scheduled-tasks/references'
import { isActive, type Task } from '@/packages/scheduled-tasks/schedule'

export default function ScheduledTaskCard({ message }: { message: Message }) {
  const { t } = useTranslation()
  const [editing, setEditing] = useState<Task>()
  const { tasks, runs, blocked, ready, failed } = useSchedules()
  const { actions } = taskReferences(message)
  return (
    <>
      {Array.from(actions, ([id, status]) => {
        const task = tasks.find((item) => item.id === id)
        if (!task)
          return ready && !failed ? (
            <Text key={id} size="sm" c="dimmed">
              {status === 'deleted' ? t('Scheduled task deleted') : t('Task not found')}
            </Text>
          ) : null
        const current = runs.find((run) => run.taskId === id && isActive(run))
        return (
          <div key={id} className="my-3 rounded-xl border border-solid border-chatbox-border-primary p-4 max-w-lg">
            <Group wrap="nowrap">
              <IconCalendarTime size={20} className="shrink-0 text-chatbox-tint-brand" />
              <div className="min-w-0 flex-1">
                <Text size="sm" fw={600} truncate>
                  {task.name}
                </Text>
                <Text size="xs" c="dimmed">
                  <ScheduleLabel task={task} />
                </Text>
              </div>
              <Button size="xs" variant="light" disabled={failed || !!current} onClick={() => setEditing(task)}>
                {t('Review')}
              </Button>
            </Group>
            <Text size="sm" mt="sm" lineClamp={3}>
              {task.prompt}
            </Text>
            <Group justify="space-between" mt="sm" gap="xs">
              <Text size="xs" c="dimmed">
                {taskStatusText(task, current, blocked.has(id))}
              </Text>
              <Button
                size="compact-xs"
                variant="subtle"
                onClick={() => navigateToDynamicPath({ to: '/scheduled-tasks' })}
              >
                {status === 'created' || status === 'existing'
                  ? `✓ ${t('Scheduled task created')}`
                  : status === 'canceled'
                    ? t('Canceled')
                    : `✓ ${t('Scheduled task updated')}`}
              </Button>
            </Group>
          </div>
        )
      })}
      {editing && <TaskEditor initial={editing} editing onClose={() => setEditing(undefined)} />}
    </>
  )
}
