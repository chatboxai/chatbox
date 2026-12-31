import { Button, Chip, Group, SegmentedControl, Text, Textarea } from '@mantine/core'
import { TestId } from '@shared/automation/testids'
import { getDefaultPrompt } from '@shared/defaults'
import type { Settings } from '@shared/types'
import { MAX_TOOL_CALLS_BEFORE_CONFIRMATION } from '@shared/utils/tool-call-limit-pause'
import { createFileRoute } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import { ContextLimitSettingRow, NO_CONTEXT_LIMIT, SamplingParamControl } from '@/components/settings/ParamControl'
import {
  SettingRow,
  SettingSwitchRow,
  SettingsPage,
  SettingsSection,
  useSettingsDensity,
} from '@/components/settings/SettingsLayout'
import { useSettingsStore } from '@/stores/settingsStore'
import { useUIStore } from '@/stores/uiStore'
import { getMessageMetaUpdate, getSelectedMessageMeta, MESSAGE_META_OPTIONS } from './-messageMeta'

export const Route = createFileRoute('/settings/chat')({
  component: RouteComponent,
})

type BooleanSettingKey = {
  [K in keyof Settings]-?: Settings[K] extends boolean | undefined ? K : never
}[keyof Settings]

export function RouteComponent() {
  const { t } = useTranslation()
  const { setSettings, ...settings } = useSettingsStore((state) => state)
  const density = useSettingsDensity()
  const showCopilotsInNewSession = useUIStore((s) => s.showCopilotsInNewSession)
  const setShowCopilotsInNewSession = useUIStore((s) => s.setShowCopilotsInNewSession)
  const temperatureControl = (fieldId?: string) => (
    <SamplingParamControl
      inputId={fieldId}
      kind="temperature"
      inputTestId={TestId.settings.temperature}
      value={settings.temperature}
      onChange={(v) => setSettings({ temperature: v })}
    />
  )
  const defaultPrompt = getDefaultPrompt()
  const promptIsDefault = (settings.defaultPrompt ?? '') === defaultPrompt
  const defaultsUntouched =
    promptIsDefault &&
    settings.maxContextMessageCount === undefined &&
    settings.temperature === undefined &&
    settings.topP === undefined &&
    (settings.stream ?? true)

  const toggle = (key: BooleanSettingKey) => (checked: boolean) => {
    setSettings({ [key]: checked } as Partial<Settings>)
  }

  return (
    <SettingsPage
      title={t('Chat')}
      description={t(
        'Defaults for new chats and how messages are shown. Each chat can override them in its conversation settings.'
      )}
    >
      <SettingsSection
        title={t('New chat defaults')}
        action={
          <Button
            variant="subtle"
            color="chatbox-gray"
            size="compact-sm"
            disabled={defaultsUntouched}
            onClick={() =>
              setSettings({
                defaultPrompt,
                maxContextMessageCount: undefined,
                temperature: undefined,
                topP: undefined,
                stream: true,
              })
            }
          >
            {t('Restore all defaults')}
          </Button>
        }
        footer={
          <ContextLimitSettingRow
            testId={TestId.settings.maxContext}
            inputTestId={TestId.settings.maxContextCustom}
            value={settings.maxContextMessageCount ?? NO_CONTEXT_LIMIT}
            onChange={(v) => setSettings({ maxContextMessageCount: v })}
          />
        }
      >
        <SettingRow
          settingId="system-prompt"
          label={t('System prompt')}
          description={t('The first instruction sent to the model')}
          controlLayout="block"
          control={(fieldId) => (
            <div className="flex flex-col gap-1.5">
              <Textarea
                id={fieldId}
                data-testid={TestId.settings.defaultPrompt}
                aria-label={t('System prompt') ?? undefined}
                value={settings.defaultPrompt || ''}
                autosize
                minRows={2}
                maxRows={12}
                onChange={(e) => setSettings({ defaultPrompt: e.currentTarget.value })}
              />
              {promptIsDefault ? (
                <Text fz={12} c="chatbox-tertiary">
                  {t('Default')}
                </Text>
              ) : (
                <Button
                  variant="subtle"
                  color="chatbox-gray"
                  size="compact-xs"
                  className="self-start"
                  onClick={() => setSettings({ defaultPrompt })}
                >
                  {t('Reset to Default')}
                </Button>
              )}
            </div>
          )}
        />
        <SettingRow
          settingId="temperature"
          label={t('Temperature')}
          description={t('Lower is steadier, higher is more varied')}
          controlLayout="block"
          control={temperatureControl}
        />
        <SettingRow
          settingId="top-p"
          label="Top P"
          description={t('Usually adjusted instead of temperature, not together')}
          controlLayout="block"
          control={(fieldId) => (
            <SamplingParamControl
              inputId={fieldId}
              kind="topP"
              inputTestId={TestId.settings.topP}
              value={settings.topP}
              onChange={(v) => setSettings({ topP: v })}
            />
          )}
        />
        <SettingSwitchRow
          settingId="stream"
          label={t('Stream output')}
          description={t('Show replies as they are written')}
          checked={settings.stream ?? true}
          onChange={(checked) => setSettings({ stream: checked })}
        />
        <SettingSwitchRow
          settingId="show-copilots"
          label={t('Show My Copilots in New Conversations')}
          checked={showCopilotsInNewSession}
          onChange={setShowCopilotsInNewSession}
        />
      </SettingsSection>

      <SettingsSection title={t('Message display')}>
        <SettingRow
          settingId="message-layout"
          label={t('Message layout')}
          control={
            <SegmentedControl
              size={density === 'touch' ? 'sm' : 'xs'}
              radius="md"
              value={settings.messageLayout ?? 'classic'}
              onChange={(value) => {
                if (value === 'classic' || value === 'bubble') setSettings({ messageLayout: value })
              }}
              data={[
                { value: 'classic', label: t('Classic') },
                { value: 'bubble', label: t('Bubble') },
              ]}
            />
          }
        />
        <SettingRow
          settingId="message-meta"
          label={t('Message info')}
          description={t('Shown below each message.')}
          controlLayout="block"
          control={
            <Chip.Group
              multiple
              value={getSelectedMessageMeta(settings)}
              onChange={(values) => setSettings(getMessageMetaUpdate(values))}
            >
              <Group gap={6}>
                {MESSAGE_META_OPTIONS.map((option) => (
                  <Chip key={option.key} value={option.key} size={density === 'touch' ? 'sm' : 'xs'} radius="md">
                    {t(option.label)}
                  </Chip>
                ))}
              </Group>
            </Chip.Group>
          }
        />
        <SettingSwitchRow
          settingId="show-avatar"
          label={t('Show Avatar')}
          checked={settings.showAvatar ?? true}
          onChange={(checked) => setSettings({ showAvatar: checked })}
        />
        <SettingSwitchRow
          settingId="hide-system-prompt"
          label={t('Hide system prompt')}
          checked={settings.hideSystemPromptMessage}
          onChange={toggle('hideSystemPromptMessage')}
        />
        <SettingSwitchRow
          settingId="auto-scroll"
          label={t('Auto-scroll new messages to top')}
          checked={settings.autoScrollNewMessagesToTop}
          onChange={toggle('autoScrollNewMessagesToTop')}
        />
      </SettingsSection>

      <SettingsSection title={t('Input & rendering')}>
        <SettingSwitchRow
          settingId="auto-title"
          label={t('Auto-Generate Chat Titles')}
          checked={settings.autoGenerateTitle}
          onChange={toggle('autoGenerateTitle')}
        />
        <SettingSwitchRow
          settingId="pause-on-tool-call-limit"
          switchTestId={TestId.settings.pauseOnToolCallLimitSwitch}
          label={t('Pause after every {{count}} steps', { count: MAX_TOOL_CALLS_BEFORE_CONFIRMATION })}
          description={t(
            "Long tasks pause for confirmation after every {{count}} steps so you can check they're on track. Individual chats can override this in their conversation settings.",
            { count: MAX_TOOL_CALLS_BEFORE_CONFIRMATION }
          )}
          checked={settings.pauseOnToolCallLimit ?? true}
          onChange={(checked) => setSettings({ pauseOnToolCallLimit: checked })}
        />
        <SettingSwitchRow
          settingId="spell-check"
          label={t('Spell Check')}
          checked={settings.spellCheck}
          onChange={toggle('spellCheck')}
        />
        <SettingSwitchRow
          settingId="paste-long-text"
          label={t('Paste long text as a file')}
          description={t(
            'Pasting long text will automatically insert it as a file, keeping chats clean and reducing token usage with prompt caching.'
          )}
          checked={settings.pasteLongTextAsAFile}
          onChange={toggle('pasteLongTextAsAFile')}
        />
        <SettingSwitchRow
          settingId="high-resolution-image-uploads"
          label={t('High-resolution image uploads')}
          description={t(
            'Keep more detail in new JPEG and PNG attachments (up to 4096 px per side and 10 MB after encoding). Models may resize or reject larger images. Reattach images to apply this setting.'
          )}
          checked={settings.highResolutionImageUploads === true}
          onChange={toggle('highResolutionImageUploads')}
        />
        <SettingSwitchRow
          settingId="inject-metadata"
          label={t('Inject default metadata')}
          description={t('e.g., Model Name, Current Date')}
          checked={settings.injectDefaultMetadata}
          onChange={toggle('injectDefaultMetadata')}
        />
        <SettingSwitchRow
          settingId="markdown"
          label={t('Markdown Rendering')}
          checked={settings.enableMarkdownRendering}
          onChange={toggle('enableMarkdownRendering')}
        />
        <SettingSwitchRow
          settingId="latex"
          indent
          label={t('LaTeX Rendering')}
          description={t('Requires Markdown rendering')}
          disabled={!settings.enableMarkdownRendering}
          checked={settings.enableMarkdownRendering && settings.enableLaTeXRendering}
          onChange={toggle('enableLaTeXRendering')}
        />
        <SettingSwitchRow
          settingId="mermaid"
          indent
          label={t('Mermaid Diagrams & Charts Rendering')}
          description={t('Requires Markdown rendering')}
          disabled={!settings.enableMarkdownRendering}
          checked={settings.enableMarkdownRendering && settings.enableMermaidRendering}
          onChange={toggle('enableMermaidRendering')}
        />
        <SettingSwitchRow
          settingId="auto-collapse-code"
          label={t('Auto-collapse code blocks')}
          checked={settings.autoCollapseCodeBlock}
          onChange={toggle('autoCollapseCodeBlock')}
        />
        <SettingSwitchRow
          settingId="auto-preview-artifacts"
          label={t('Auto-preview artifacts')}
          description={t('Automatically render generated artifacts (e.g., HTML with CSS, JS, Tailwind)')}
          checked={settings.autoPreviewArtifacts}
          onChange={toggle('autoPreviewArtifacts')}
        />
      </SettingsSection>
    </SettingsPage>
  )
}
