import { ActionIcon, Button, Group, Menu, Modal, Stack, Text, Tooltip, UnstyledButton } from '@mantine/core'
import {
  IconCalendarTime,
  IconChevronRight,
  IconClockHour4,
  IconDots,
  IconEdit,
  IconFileText,
  IconNews,
  IconPlayerPause,
  IconPlayerPlay,
  IconPlus,
  IconRefresh,
  IconTrash,
} from '@tabler/icons-react'
import { createFileRoute, redirect } from '@tanstack/react-router'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import Page from '@/components/layout/Page'
import { dateTime, newTask, ScheduleLabel, TaskEditor, taskStatusText } from '@/components/scheduled-tasks/TaskEditor'
import { pause, remove, runNow, statusText, stop, useSchedules } from '@/packages/scheduled-tasks/controller'
import { isActive, type Run, type Task } from '@/packages/scheduled-tasks/schedule'
import platform from '@/platform'
import { switchCurrentSession } from '@/stores/session/crud'
import { getSessionHeader } from '@/stores/session/session-settings'
import { add as toast } from '@/stores/toastActions'

export const Route = createFileRoute('/scheduled-tasks')({
  beforeLoad: () => {
    if (platform.type !== 'desktop') throw redirect({ to: '/' })
  },
  component: ScheduledTasks,
})

function RunRow({ run }: { run: Run }) {
  const { t } = useTranslation()
  const open = async () => {
    if (!run.sessionId) return
    if (await getSessionHeader(run.sessionId)) switchCurrentSession(run.sessionId)
    else toast(t('Chat not found'))
  }
  const failed = ['failed', 'interrupted', 'timeout'].includes(run.status)
  return (
    <div className="flex items-center gap-3 border-0 border-b border-solid border-chatbox-border-primary py-3">
      <UnstyledButton disabled={!run.sessionId} onClick={() => void open()} className="min-w-0 flex-1 group">
        <Text fw={500} size="sm" truncate className="group-hover:underline">
          {run.name}
        </Text>
        <Text size="xs" c="dimmed" mt={4}>
          {run.manual ? t('Run now') : dateTime(run.due)}
          {run.manual || run.started - run.due >= 60000 ? ` → ${dateTime(run.started)}` : ''}
          {run.tokens !== undefined ? ` · ${run.tokens} tokens` : ''}
        </Text>
        {run.error && (
          <Text c="chatbox-error" size="xs">
            {run.error}
          </Text>
        )}
      </UnstyledButton>
      <Text
        size="xs"
        c={
          failed
            ? 'chatbox-error'
            : run.status === 'waiting'
              ? 'chatbox-warning'
              : run.status === 'completed'
                ? 'chatbox-success'
                : 'dimmed'
        }
      >
        {statusText(run.status)}
      </Text>
      {run.status === 'running' ? (
        <Button color="chatbox-error" variant="subtle" size="compact-sm" onClick={() => void stop(run.id)}>
          {t('Stop')}
        </Button>
      ) : (
        <>
          {run.status === 'waiting' && (
            <Button color="chatbox-error" variant="subtle" size="compact-sm" onClick={() => void stop(run.id)}>
              {t('Cancel')}
            </Button>
          )}
          {run.sessionId && (
            <ActionIcon variant="subtle" color="chatbox-gray" aria-label={t('Open chat')} onClick={() => void open()}>
              <IconChevronRight size={16} />
            </ActionIcon>
          )}
        </>
      )}
    </div>
  )
}

function ScheduledTasks() {
  const { t } = useTranslation()
  const { tasks, runs, ready, failed, blocked } = useSchedules()
  const [editor, setEditor] = useState<Task>()
  const [deleting, setDeleting] = useState<Task>()
  const [filter, setFilter] = useState('')
  const [count, setCount] = useState(10)
  const history = runs.filter((run) => !filter || run.taskId === filter)
  const examples = [
    {
      icon: IconNews,
      name: t('Morning briefing'),
      prompt: t(
        'Search the web for the most important news from the past day. Summarize it with links to the sources.'
      ),
    },
    {
      icon: IconFileText,
      name: t('Daily project summary'),
      prompt: t('Review the changes in this project today and draft a short progress report.'),
      work: true,
    },
    {
      icon: IconRefresh,
      name: t('Weekly review'),
      prompt: t('Summarize this week’s work in the project and suggest priorities for next week.'),
      work: true,
      weekly: true,
    },
  ]
  return (
    <Page title={t('Scheduled tasks')}>
      <div className="max-w-[840px] mx-auto px-5 sm:px-10 py-8 sm:py-12">
        <Group justify="space-between" mb="sm">
          <Text component="h2" fz={24} fw={600}>
            {t('Scheduled tasks')}
          </Text>
          <Button
            radius="xl"
            size="sm"
            leftSection={<IconPlus size={16} />}
            disabled={!ready || failed}
            onClick={() => setEditor(newTask())}
          >
            {t('New Task')}
          </Button>
        </Group>
        <Text c="dimmed" size="sm" mb="xl">
          {t(
            'Tasks run on this computer. Chatbox stays in the background when you close the window. After wake or restart, Chatbox runs only the most recent missed occurrence of each task.'
          )}
        </Text>
        {failed ? (
          <Text c="chatbox-error">{t('Could not access scheduled tasks. Restart Chatbox to retry.')}</Text>
        ) : !ready ? (
          <Text>{t('Loading...')}</Text>
        ) : (
          <>
            {tasks.length === 0 ? (
              <div className="grid gap-3 sm:grid-cols-3">
                {examples.map((example) => (
                  <UnstyledButton
                    key={example.name}
                    className="flex flex-col items-start rounded-xl border border-solid border-chatbox-border-primary p-4 hover:bg-chatbox-background-secondary"
                    onClick={() =>
                      setEditor({
                        ...newTask(),
                        name: example.name,
                        prompt: example.prompt,
                        mode: example.work ? 'work' : 'chat',
                        schedule: {
                          kind: 'weekly',
                          days: example.weekly ? [5] : example.work ? [1, 2, 3, 4, 5] : [1, 2, 3, 4, 5, 6, 0],
                          time: example.work ? '18:00' : '09:00',
                        },
                      })
                    }
                  >
                    <example.icon size={21} stroke={1.6} className="text-chatbox-tint-brand mb-4" />
                    <Text fw={500} size="sm">
                      {example.name}
                    </Text>
                    <Text size="xs" c="dimmed" mt={6} lineClamp={3}>
                      {example.prompt}
                    </Text>
                  </UnstyledButton>
                ))}
              </div>
            ) : (
              <div className="divide-y divide-chatbox-border-primary">
                {tasks.map((task) => {
                  const current = runs.find((run) => run.taskId === task.id && isActive(run))
                  const canRun = !current && !runs.some((r) => r.status === 'running') && !blocked.has(task.id)
                  return (
                    <div key={task.id} className="flex items-center gap-2 py-4">
                      <div className="rounded-xl bg-chatbox-background-secondary p-2 mr-1">
                        <IconCalendarTime size={21} stroke={1.6} />
                      </div>
                      <UnstyledButton
                        className="flex-1 min-w-0"
                        aria-pressed={filter === task.id}
                        onClick={() => setFilter(filter === task.id ? '' : task.id)}
                      >
                        <Text size="sm" fw={600} truncate>
                          {task.name}
                        </Text>
                        <Text size="xs" c="dimmed" mt={4}>
                          <ScheduleLabel task={task} /> · {task.mode === 'chat' ? t('Chat Mode') : t('Work Mode')}
                        </Text>
                        <Text size="xs" c="dimmed" mt={3}>
                          {taskStatusText(task, current, blocked.has(task.id))}
                        </Text>
                      </UnstyledButton>
                      <Tooltip label={t('Run now')}>
                        <ActionIcon
                          variant="subtle"
                          color="chatbox-gray"
                          aria-label={t('Run now')}
                          disabled={!canRun}
                          onClick={() => runNow(task.id)}
                        >
                          <IconPlayerPlay size={17} />
                        </ActionIcon>
                      </Tooltip>
                      <Menu position="bottom-end" shadow="sm" width={164}>
                        <Menu.Target>
                          <ActionIcon variant="subtle" color="chatbox-gray" aria-label={t('More')}>
                            <IconDots size={18} />
                          </ActionIcon>
                        </Menu.Target>
                        <Menu.Dropdown>
                          <Menu.Item
                            leftSection={<IconEdit size={15} />}
                            disabled={!!current}
                            onClick={() => setEditor(task)}
                          >
                            {t('Edit')}
                          </Menu.Item>
                          {task.nextAt !== null && (
                            <Menu.Item
                              leftSection={task.paused ? <IconPlayerPlay size={15} /> : <IconPlayerPause size={15} />}
                              onClick={() => void pause(task.id)}
                            >
                              {task.paused ? t('Resume') : t('Pause')}
                            </Menu.Item>
                          )}
                          <Menu.Item
                            color="chatbox-error"
                            disabled={current?.status === 'running'}
                            leftSection={<IconTrash size={15} />}
                            onClick={() => setDeleting(task)}
                          >
                            {t('Delete')}
                          </Menu.Item>
                        </Menu.Dropdown>
                      </Menu>
                    </div>
                  )
                })}
              </div>
            )}
            <Group justify="space-between" mt={36} mb="xs">
              <Text fw={600}>
                {t('Recent runs')}
                {filter ? ` · ${tasks.find((task) => task.id === filter)?.name}` : ''}
              </Text>
              {filter && (
                <Button variant="subtle" size="compact-sm" onClick={() => setFilter('')}>
                  {t('Show all')}
                </Button>
              )}
            </Group>
            {history.length === 0 ? (
              <Stack
                align="center"
                gap="xs"
                className="border border-dashed border-chatbox-border-primary rounded-xl py-10"
              >
                <IconClockHour4 size={25} stroke={1.5} className="text-chatbox-tint-tertiary" />
                <Text size="sm" c="dimmed">
                  {t('No runs yet')}
                </Text>
              </Stack>
            ) : (
              history.slice(0, count).map((run) => <RunRow key={run.id} run={run} />)
            )}
            {history.length > count && (
              <Button variant="subtle" onClick={() => setCount(count + 10)}>
                {t('Show more')}
              </Button>
            )}
          </>
        )}
      </div>
      {editor && (
        <TaskEditor
          initial={editor}
          editing={tasks.some((item) => item.id === editor.id)}
          onClose={() => setEditor(undefined)}
        />
      )}
      <Modal centered opened={!!deleting} onClose={() => setDeleting(undefined)} title={t('Delete task?')}>
        <Text size="sm">{deleting?.name}</Text>
        <Text size="sm" c="dimmed" my="sm">
          {t('Run history will be removed. Existing chats will be kept.')}
        </Text>
        <Group justify="end">
          <Button variant="default" onClick={() => setDeleting(undefined)}>
            {t('Cancel')}
          </Button>
          <Button
            color="chatbox-error"
            onClick={() => {
              if (deleting) void remove(deleting.id)
              setFilter('')
              setDeleting(undefined)
            }}
          >
            {t('Delete')}
          </Button>
        </Group>
      </Modal>
    </Page>
  )
}
