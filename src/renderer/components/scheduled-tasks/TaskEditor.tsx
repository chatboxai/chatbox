import { Button, Checkbox, Group, Modal, MultiSelect, NumberInput, Select, Stack, Text } from '@mantine/core'
import {
  IconAdjustmentsHorizontal,
  IconBell,
  IconCalendarEvent,
  IconChevronDown,
  IconClock,
  IconRepeat,
  type TablerIcon,
} from '@tabler/icons-react'
import i18next from 'i18next'
import { useAtomValue } from 'jotai'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useKnowledgeBases } from '@/hooks/knowledge-base'
import { platformTypeAtom } from '@/hooks/useNeedRoomForWinControls'
import { save, statusText } from '@/packages/scheduled-tasks/controller'
import {
  MAX_INTERVAL_MINUTES,
  nextOccurrence,
  type Run,
  type Schedule,
  scheduleSchema,
  type Task,
  taskDefaults,
} from '@/packages/scheduled-tasks/schedule'
import { initEmptyChatSession } from '@/stores/sessionHelpers'
import { TaskInstructions } from './TaskInstructions'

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
  if (rule.kind === 'minutely') return t('Every {{minutes}} min', { minutes: rule.minutes })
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

function switchSchedule(value: string, rule: Schedule): Schedule {
  if (value === 'once') return { kind: 'once', at: Math.ceil(Date.now() / 60000) * 60000 + 3600000 }
  if (value === 'interval') return { kind: 'hourly', hours: 1 }
  return {
    kind: 'weekly',
    days: value === 'daily' ? days : [1, 2, 3, 4, 5],
    time: rule.kind === 'weekly' ? rule.time : '09:00',
  }
}

function localInput(at: number) {
  const date = new Date(at)
  return new Date(at - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
}

function OptionPicker({
  label,
  value,
  onChange,
  data,
}: {
  label: string
  value: string
  onChange: (value: string) => void
  data: { value: string; label: string }[]
}) {
  const platformType = useAtomValue(platformTypeAtom)
  if (platformType !== 'win32') {
    return (
      <div className="relative min-w-0">
        <select
          aria-label={label}
          className="block h-8 max-w-full cursor-pointer appearance-none truncate rounded-lg border-0 bg-transparent ps-2 pe-6 text-end text-sm text-chatbox-tint-secondary hover:bg-chatbox-background-secondary focus-visible:outline-chatbox-tint-brand [field-sizing:content]"
          value={value}
          onChange={(e) => onChange(e.currentTarget.value)}
        >
          {data.map((item) => (
            <option key={item.value} value={item.value}>
              {item.label}
            </option>
          ))}
        </select>
        <IconChevronDown
          aria-hidden
          size={15}
          className="pointer-events-none absolute end-1 top-1/2 -translate-y-1/2 text-chatbox-tint-secondary"
        />
      </div>
    )
  }

  return (
    <Select
      aria-label={label}
      data={data}
      value={value}
      allowDeselect={false}
      onChange={(next) => {
        if (next !== null) onChange(next)
      }}
      variant="unstyled"
      rightSection={<IconChevronDown size={15} aria-hidden />}
      rightSectionWidth={24}
      rightSectionPointerEvents="none"
      checkIconPosition="right"
      comboboxProps={{ position: 'bottom-end', width: 'max-content', withinPortal: true }}
      withScrollArea={false}
      classNames={{
        root: 'min-w-0 max-w-full',
        input: 'truncate rounded-lg hover:bg-chatbox-background-secondary focus-visible:outline-chatbox-tint-brand',
        section: 'text-chatbox-tint-secondary',
        option: '[&[data-checked]:not([data-combobox-selected])]:text-chatbox-tint-brand',
      }}
      styles={{
        input: {
          fieldSizing: 'content',
          width: 'auto',
          maxWidth: '100%',
          paddingInline: '8px 24px',
          textAlign: 'end',
          color: 'var(--chatbox-tint-secondary)',
        },
        dropdown: { minWidth: 152, maxWidth: 'calc(100vw - 24px)' },
        option: { paddingInline: 12, textAlign: 'start' },
      }}
    />
  )
}

function SettingRow({ icon: Icon, label, children }: { icon: TablerIcon; label: string; children: ReactNode }) {
  return (
    <div className="flex min-h-12 flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2">
      <div className="flex shrink-0 items-center gap-2.5 text-sm font-medium">
        <Icon aria-hidden size={17} stroke={1.7} className="text-chatbox-tint-secondary" />
        {label}
      </div>
      {children}
    </div>
  )
}

function IntervalInput({
  rule,
  onChange,
}: {
  rule: Extract<Schedule, { kind: 'minutely' | 'hourly' }>
  onChange: (schedule: Schedule) => void
}) {
  const { t } = useTranslation()
  const minutes = rule.kind === 'minutely'
  const amount = minutes ? rule.minutes : rule.hours
  const max = minutes ? MAX_INTERVAL_MINUTES : 24
  const change = (kind: string, value: number) =>
    onChange(kind === 'minutely' ? { kind, minutes: value } : { kind: 'hourly', hours: value })
  return (
    <Group gap={6} wrap="nowrap">
      <span className="text-sm text-chatbox-tint-secondary">{t('Every')}</span>
      <NumberInput
        aria-label={String(minutes ? t('Interval (minutes)') : t('Interval (hours)'))}
        w={84}
        min={1}
        max={max}
        clampBehavior="none"
        error={amount > max ? `1–${max}` : undefined}
        allowDecimal={false}
        allowNegative={false}
        value={amount || ''}
        onChange={(value) => change(rule.kind, Number(value))}
      />
      <OptionPicker
        label={t('Interval unit')}
        value={rule.kind}
        onChange={(kind) => change(kind, amount)}
        data={[
          { value: 'minutely', label: t('min') },
          { value: 'hourly', label: t('hr') },
        ]}
      />
    </Group>
  )
}

function TaskSchedule({
  task,
  set,
  next,
  showChangeOption,
}: {
  task: Task
  set: (patch: Partial<Task>) => void
  next: number | null
  showChangeOption: boolean
}) {
  const { t } = useTranslation()
  const rule = task.schedule
  const [weekly, setWeekly] = useState(rule.kind === 'weekly' && rule.days.length !== 7)
  const interval = rule.kind === 'minutely' || rule.kind === 'hourly'
  const repeat = interval ? 'interval' : rule.kind === 'once' ? 'once' : weekly ? 'weekly' : 'daily'
  return (
    <div className="rounded-2xl border border-solid border-chatbox-border-primary px-4">
      <SettingRow icon={IconCalendarEvent} label={t('Schedule')}>
        <OptionPicker
          label={t('Schedule')}
          value={repeat}
          onChange={(value) => {
            setWeekly(value === 'weekly')
            set({ schedule: switchSchedule(value, rule) })
          }}
          data={[
            { value: 'once', label: t('Once') },
            { value: 'interval', label: t('Fixed interval') },
            { value: 'daily', label: t('Every day') },
            { value: 'weekly', label: t('Every week') },
          ]}
        />
      </SettingRow>
      <div className="border-0 border-y border-solid border-chatbox-border-primary">
        <SettingRow icon={interval ? IconRepeat : IconClock} label={interval ? t('Interval') : t('Time')}>
          {interval ? (
            <IntervalInput rule={rule} onChange={(schedule) => set({ schedule })} />
          ) : (
            <input
              type={rule.kind === 'once' ? 'datetime-local' : 'time'}
              aria-label={String(t('Time'))}
              required
              className="h-8 min-w-0 rounded-lg border-0 bg-transparent px-1.5 text-sm tabular-nums text-chatbox-tint-secondary hover:bg-chatbox-background-secondary focus-visible:outline-chatbox-tint-brand"
              value={rule.kind === 'once' ? (rule.at ? localInput(rule.at) : '') : rule.time}
              onChange={(e) => {
                const value = e.currentTarget.value
                set({
                  schedule:
                    rule.kind === 'once' ? { kind: 'once', at: new Date(value).getTime() } : { ...rule, time: value },
                })
              }}
            />
          )}
        </SettingRow>
        {rule.kind === 'weekly' && weekly && (
          <div className="grid grid-cols-7 gap-1 pb-3">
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
                    set({ schedule: { ...rule, days: days.filter((d) => (d === day ? !on : rule.days.includes(d))) } })
                  }
                >
                  {weekday(day)}
                </Button>
              )
            })}
          </div>
        )}
        {next !== null && (
          <div className="pb-3 ps-[27px] text-xs text-chatbox-tint-secondary">
            {t('Next run')} · {dateTime(next)} · {Intl.DateTimeFormat().resolvedOptions().timeZone}
          </div>
        )}
      </div>
      <SettingRow icon={IconBell} label={t('Notifications')}>
        <OptionPicker
          label={t('Notifications')}
          value={task.notify}
          onChange={(notify) => set({ notify: notify as Task['notify'] })}
          data={[
            { value: 'always', label: t('Every run') },
            ...(showChangeOption ? [{ value: 'changes', label: t('Only when results change') }] : []),
            { value: 'never', label: t('Off') },
          ]}
        />
      </SettingRow>
    </div>
  )
}

export function TaskEditor({ initial, editing, onClose }: { initial: Task; editing: boolean; onClose: () => void }) {
  const { t } = useTranslation()
  const [task, setTask] = useState(initial)
  const [busy, setBusy] = useState(false)
  const [advanced, setAdvanced] = useState(false)
  const advancedSection = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (advanced) advancedSection.current?.scrollIntoView({ block: 'nearest' })
  }, [advanced])
  const [error, setError] = useState('')
  const { data: bases } = useKnowledgeBases()
  const set = (patch: Partial<Task>) => {
    setTask((current) => ({ ...current, ...patch }))
    setError('')
  }
  const rule = task.schedule
  const valid = scheduleSchema.safeParse(rule).success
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
    <Modal
      opened
      onClose={onClose}
      centered
      size={560}
      padding="lg"
      styles={{
        content: { display: 'flex', flexDirection: 'column', overflow: 'hidden' },
        title: { fontSize: '1.125rem' },
        header: { paddingBottom: '1rem', flexShrink: 0 },
        body: { display: 'flex', flexDirection: 'column', minHeight: 0, padding: 0 },
      }}
      title={editing ? t('Edit task') : t('New Task')}
      radius="lg"
    >
      <form
        className="flex min-h-0 flex-col"
        onSubmit={(event) => {
          event.preventDefault()
          void submit()
        }}
      >
        <Stack gap="md" px="lg" className="min-h-0 overflow-y-auto">
          <TaskInstructions task={task} set={set} />
          <TaskSchedule task={task} set={set} next={next} showChangeOption={editing && initial.notify === 'changes'} />
          {advanced && (
            <Stack
              ref={advancedSection}
              gap="sm"
              className="rounded-2xl border border-solid border-chatbox-border-primary p-4"
            >
              <Group justify="space-between" gap="xs">
                <Checkbox
                  label={t('Web Search')}
                  checked={task.web}
                  onChange={(e) => set({ web: e.currentTarget.checked })}
                />
                <NumberInput
                  label={t('Run limit (minutes)')}
                  styles={{ root: { display: 'flex', alignItems: 'center', gap: 12 }, wrapper: { width: 84 } }}
                  value={task.minutes}
                  min={1}
                  max={180}
                  allowDecimal={false}
                  onChange={(v) => set({ minutes: Number(v) })}
                />
              </Group>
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
            </Stack>
          )}
          {error && (
            <Text size="sm" c="chatbox-error">
              {error}
            </Text>
          )}
        </Stack>
        <Group justify="space-between" gap="xs" px="lg" pt="md" pb="lg" className="shrink-0">
          <button
            type="button"
            aria-expanded={advanced}
            className="inline-flex h-9 cursor-pointer items-center gap-2 rounded-lg border-0 bg-transparent px-1 text-sm text-chatbox-tint-secondary hover:text-chatbox-tint-primary"
            onClick={() => setAdvanced(!advanced)}
          >
            <IconAdjustmentsHorizontal size={17} stroke={1.7} />
            {t('Advanced')}
            <IconChevronDown size={14} className={advanced ? 'rotate-180' : undefined} />
          </button>
          <Group gap="xs">
            <Button variant="default" radius="xl" h={36} px="lg" onClick={onClose}>
              {t('Cancel')}
            </Button>
            <Button
              type="submit"
              radius="xl"
              h={36}
              px="lg"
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
        </Group>
      </form>
    </Modal>
  )
}
