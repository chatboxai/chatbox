import {
  Button,
  Checkbox,
  Group,
  Modal,
  MultiSelect,
  NativeSelect,
  NumberInput,
  SegmentedControl,
  Stack,
  Text,
  Textarea,
  TextInput,
} from '@mantine/core'
import { IconChevronDown, IconFolder, IconX } from '@tabler/icons-react'
import i18next from 'i18next'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ModelSelectorV2 } from '@/components/ModelSelectorV2'
import { useKnowledgeBases } from '@/hooks/knowledge-base'
import { save, statusText } from '@/packages/scheduled-tasks/controller'
import { nextOccurrence, type Run, type Task, taskDefaults } from '@/packages/scheduled-tasks/schedule'
import platform from '@/platform'
import { initEmptyChatSession } from '@/stores/sessionHelpers'

const days = [1, 2, 3, 4, 5, 6, 0]
export function weekday(day: number) {
  return new Date(2024, 0, 7 + day).toLocaleDateString(i18next.language, { weekday: 'short' })
}
export function dateTime(at: number) {
  return new Date(at).toLocaleString(i18next.language, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

export function newTask(): Task {
  const model = initEmptyChatSession().settings
  return taskDefaults(model?.provider ?? '', model?.modelId ?? '')
}

export function ScheduleLabel({ task }: { task: Task }) {
  const { t } = useTranslation()
  const rule = task.schedule
  if (rule.kind === 'once') return t('Once')
  if (rule.kind === 'hourly') return t('Every {{hours}} h', { hours: rule.hours })
  return `${rule.days.length === 7 ? t('Daily') : rule.days.map(weekday).join(' ')} · ${rule.time}`
}

export function taskStatusText(task: Task, current: Run | undefined, blocked: boolean) {
  if (current) return statusText(current.status)
  if (task.paused) return i18next.t('Paused')
  if (task.nextAt === null) return i18next.t('Completed')
  if (blocked && task.nextAt <= Date.now()) return i18next.t('Waiting for network to reconnect')
  return `${i18next.t('Next run')} · ${dateTime(task.nextAt)}`
}

function localInput(at: number) {
  const date = new Date(at)
  return new Date(at - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
}

export function TaskEditor({ initial, editing, onClose }: { initial: Task; editing: boolean; onClose: () => void }) {
  const { t } = useTranslation()
  const [task, setTask] = useState(initial)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const { data: bases } = useKnowledgeBases()
  const set = (patch: Partial<Task>) => {
    setTask((current) => ({ ...current, ...patch }))
    setError('')
  }
  const rule = task.schedule
  const repeat = rule.kind === 'weekly' && rule.days.length === 7 ? 'daily' : rule.kind
  const valid =
    rule.kind === 'weekly' ? rule.days.length > 0 && Boolean(rule.time) : rule.kind === 'once' ? !!rule.at : true
  const next =
    editing && JSON.stringify(rule) === JSON.stringify(initial.schedule)
      ? initial.nextAt
      : valid
        ? nextOccurrence(rule, Date.now())
        : null
  const submit = async () => {
    setBusy(true)
    try {
      await save(task)
      onClose()
    } catch {
      setBusy(false)
      setError(String(t('Check the task settings and try again.')))
    }
  }
  return (
    <Modal opened onClose={onClose} centered size={560} title={editing ? t('Edit task') : t('New Task')} radius="lg">
      <form
        onSubmit={(event) => {
          event.preventDefault()
          void submit()
        }}
      >
        <Stack gap="sm">
          <TextInput
            label={t('Name')}
            value={task.name}
            onChange={(e) => set({ name: e.currentTarget.value })}
            maxLength={120}
            data-autofocus
            required
          />
          <Textarea
            label={t('Prompt')}
            minRows={4}
            maxRows={9}
            autosize
            value={task.prompt}
            maxLength={32000}
            onChange={(e) => set({ prompt: e.currentTarget.value })}
            required
          />
          <Group wrap="nowrap" gap="xs">
            <SegmentedControl
              value={task.mode}
              data={[
                { label: t('Chat Mode'), value: 'chat' },
                { label: t('Work Mode'), value: 'work' },
              ]}
              onChange={(v) => set({ mode: v === 'work' ? 'work' : 'chat' })}
            />
            <ModelSelectorV2
              position="bottom-end"
              searchPosition="top"
              selectedProviderId={task.provider}
              selectedModelId={task.modelId}
              onSelect={(provider, modelId) => set({ provider, modelId })}
            >
              <Button
                variant="default"
                className="min-w-0 flex-1"
                rightSection={<IconChevronDown size={14} />}
                title={task.provider}
                aria-label={t('Select Model')}
              >
                <span className="truncate">{task.modelId || t('Select Model')}</span>
              </Button>
            </ModelSelectorV2>
          </Group>
          {task.mode === 'work' && (
            <>
              <Group gap="xs" wrap="nowrap">
                <Button
                  variant="default"
                  className="min-w-0 flex-1"
                  leftSection={<IconFolder size={16} />}
                  title={task.directory}
                  onClick={async () => {
                    const result = await platform.openDirectoryDialog?.()
                    if (result?.path && !result.canceled) set({ directory: result.path })
                  }}
                >
                  <span className="truncate">{task.directory || t('Choose a directory')}</span>
                </Button>
                {task.directory && (
                  <Button variant="subtle" aria-label={t('Remove')} onClick={() => set({ directory: undefined })}>
                    <IconX size={15} />
                  </Button>
                )}
                <NativeSelect
                  aria-label={String(t('Approval'))}
                  value={task.approval}
                  data={[
                    { value: 'always_ask', label: t('Always Ask') },
                    { value: 'smart', label: t('Smart Approval') },
                  ]}
                  onChange={(e) => set({ approval: e.currentTarget.value === 'smart' ? 'smart' : 'always_ask' })}
                />
              </Group>
              <Text size="xs" c="dimmed">
                {t(
                  'Work mode can use enabled tools and skills. Files in the selected directory can be read and changed without asking.'
                )}
              </Text>
            </>
          )}
          <Group grow align="end">
            <NativeSelect
              label={t('Schedule')}
              value={repeat}
              data={[
                { value: 'once', label: t('Once') },
                { value: 'hourly', label: t('Hourly') },
                { value: 'daily', label: t('Daily') },
                { value: 'weekly', label: t('Weekly') },
              ]}
              onChange={(e) => {
                const value = e.currentTarget.value
                set({
                  schedule:
                    value === 'once'
                      ? { kind: 'once', at: Math.ceil(Date.now() / 60000) * 60000 + 3600000 }
                      : value === 'hourly'
                        ? { kind: 'hourly', hours: 1 }
                        : {
                            kind: 'weekly',
                            days: value === 'daily' ? days : [1, 2, 3, 4, 5],
                            time: rule.kind === 'weekly' ? rule.time : '09:00',
                          },
                })
              }}
            />
            {rule.kind === 'once' ? (
              <TextInput
                label={t('Time')}
                type="datetime-local"
                required
                value={rule.at ? localInput(rule.at) : ''}
                onChange={(e) => set({ schedule: { ...rule, at: new Date(e.currentTarget.value).getTime() } })}
              />
            ) : rule.kind === 'hourly' ? (
              <NumberInput
                label={t('Interval (hours)')}
                min={1}
                max={24}
                allowDecimal={false}
                value={rule.hours}
                onChange={(hours) => set({ schedule: { ...rule, hours: Number(hours) } })}
              />
            ) : (
              <TextInput
                label={t('Time')}
                type="time"
                required
                value={rule.time}
                onChange={(e) => set({ schedule: { ...rule, time: e.currentTarget.value } })}
              />
            )}
          </Group>
          {rule.kind === 'weekly' && repeat === 'weekly' && (
            <Group gap={4} grow>
              {days.map((day) => {
                const on = rule.days.includes(day)
                return (
                  <Button
                    key={day}
                    aria-pressed={on}
                    variant={on ? 'light' : 'default'}
                    size="compact-sm"
                    px={0}
                    onClick={() =>
                      set({
                        schedule: { ...rule, days: days.filter((d) => (d === day ? !on : rule.days.includes(d))) },
                      })
                    }
                  >
                    {weekday(day)}
                  </Button>
                )
              })}
            </Group>
          )}
          {next !== null && (
            <Text size="xs" c="dimmed">
              {t('Next run')} · {dateTime(next)} · {Intl.DateTimeFormat().resolvedOptions().timeZone}
            </Text>
          )}
          <NativeSelect
            label={t('Notifications')}
            value={task.notify}
            data={[
              { value: 'always', label: t('Every run') },
              { value: 'changes', label: t('Only when results change') },
              { value: 'never', label: t('Off') },
            ]}
            onChange={(e) => set({ notify: e.currentTarget.value as Task['notify'] })}
          />
          <details>
            <summary className="cursor-pointer text-sm text-chatbox-tint-secondary">{t('Advanced')}</summary>
            <Stack gap="sm" mt="sm">
              <Checkbox
                label={t('Web Search')}
                checked={task.web}
                onChange={(e) => set({ web: e.currentTarget.checked })}
              />
              {!!bases?.length && (
                <MultiSelect
                  label={t('Knowledge Base')}
                  data={bases.map((base) => ({ value: String(base.id), label: base.name }))}
                  value={task.knowledgeBases.map((base) => String(base.id))}
                  onChange={(ids) =>
                    set({
                      knowledgeBases: bases
                        .filter((base) => ids.includes(String(base.id)))
                        .map(({ id, name }) => ({ id, name })),
                    })
                  }
                />
              )}
              <NumberInput
                label={t('Run limit (minutes)')}
                value={task.minutes}
                min={1}
                max={180}
                allowDecimal={false}
                onChange={(v) => set({ minutes: Number(v) })}
              />
            </Stack>
          </details>
          {error && (
            <Text size="sm" c="chatbox-error">
              {error}
            </Text>
          )}
          <Group justify="end">
            <Button variant="default" onClick={onClose}>
              {t('Cancel')}
            </Button>
            <Button
              type="submit"
              loading={busy}
              disabled={
                !task.name.trim() ||
                !task.prompt.trim() ||
                !task.provider ||
                !task.modelId ||
                !valid ||
                (!next && initial.nextAt !== null) ||
                (!editing && !next)
              }
            >
              {editing ? t('Save') : t('Create')}
            </Button>
          </Group>
        </Stack>
      </form>
    </Modal>
  )
}
