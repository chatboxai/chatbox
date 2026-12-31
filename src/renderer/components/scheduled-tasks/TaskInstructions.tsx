import { ActionIcon, Button, Group, NativeSelect, SegmentedControl, Textarea } from '@mantine/core'
import { IconChevronDown, IconFolder, IconX } from '@tabler/icons-react'
import { useTranslation } from 'react-i18next'
import { ModelSelectorV2 } from '@/components/ModelSelectorV2'
import type { Task } from '@/packages/scheduled-tasks/schedule'
import platform from '@/platform'

export function TaskInstructions({ task, set }: { task: Task; set: (patch: Partial<Task>) => void }) {
  const { t } = useTranslation()
  return (
    <div className="rounded-2xl border border-solid border-chatbox-border-primary focus-within:border-chatbox-border-secondary">
      <div className="px-4 pt-3">
        <input
          aria-label={String(t('Name'))}
          placeholder={String(t('Task name'))}
          className="block w-full border-0 border-b border-solid border-chatbox-border-primary bg-transparent p-0 pb-2 text-base font-semibold text-chatbox-tint-primary placeholder:font-normal placeholder:text-chatbox-tint-tertiary outline-none"
          value={task.name}
          onChange={(e) => set({ name: e.currentTarget.value })}
          maxLength={120}
          data-autofocus
          required
        />
        <Textarea
          aria-label={String(t('Prompt'))}
          placeholder={String(t('What should Chatbox do?'))}
          variant="unstyled"
          classNames={{ input: 'placeholder:text-chatbox-tint-tertiary' }}
          styles={{ input: { padding: '8px 0', lineHeight: 1.55 } }}
          minRows={3}
          maxRows={7}
          autosize
          value={task.prompt}
          maxLength={32000}
          onChange={(e) => set({ prompt: e.currentTarget.value })}
          required
        />
      </div>
      <div className="flex items-center justify-between gap-2 px-3 pb-3">
        <SegmentedControl
          size="xs"
          radius="md"
          className="shrink-0"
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
            variant="subtle"
            color="chatbox-gray"
            className="min-w-0"
            c="var(--chatbox-tint-secondary)"
            px="xs"
            radius="md"
            rightSection={<IconChevronDown size={14} />}
            title={task.provider}
            aria-label={String(t('Select Model'))}
          >
            <span className="truncate leading-normal">{task.modelId || t('Select Model')}</span>
          </Button>
        </ModelSelectorV2>
      </div>
      {task.mode === 'work' && (
        <div className="border-0 border-t border-solid border-chatbox-border-primary px-4 py-3">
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
              <span className="truncate leading-normal">{task.directory || t('Choose a directory')}</span>
            </Button>
            {task.directory && (
              <ActionIcon
                variant="subtle"
                color="chatbox-gray"
                aria-label={String(t('Remove'))}
                onClick={() => set({ directory: undefined })}
              >
                <IconX size={15} />
              </ActionIcon>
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
          <div className="mt-2 text-xs leading-normal text-chatbox-tint-secondary">
            {t(
              'Work mode can use enabled tools and skills. Files in the selected directory can be read and changed without asking.'
            )}
          </div>
        </div>
      )}
    </div>
  )
}
