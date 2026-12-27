import { Box, Button, Group, Paper, Stack, Text } from '@mantine/core'
import { Button as MuiButton } from '@mui/material'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { IconPencil, IconRefresh } from '@tabler/icons-react'
import { useEffect, useRef, useState } from 'react'
import { AdaptiveModal } from '../common/AdaptiveModal'
import MiniButton from '../common/MiniButton'
import PopoverConfirm from '../common/PopoverConfirm'
import { ScalableIcon } from '../common/ScalableIcon'
import SliderWithInput from '../common/SliderWithInput'

const meta: Meta = {
  title: 'Real Components/Common Controls',
  decorators: [
    (Story) => (
      <Box p="lg" bg="var(--chatbox-background-primary)" style={{ maxWidth: 900, minHeight: 540 }}>
        <Story />
      </Box>
    ),
  ],
}

export default meta

export const AdaptiveModalStates: StoryObj = {
  name: 'Adaptive modal open actions and close button states',
  parameters: {
    uiInventoryTargets: ['src/renderer/components/common/AdaptiveModal'],
  },
  render: () => {
    const [opened, setOpened] = useState(true)

    return (
      <Stack gap="lg">
        <SurfaceLabel
          title="AdaptiveModal"
          description="Actual adaptive modal shell used for shared desktop modal and mobile drawer flows."
        />
        <Button onClick={() => setOpened(true)}>Open adaptive modal</Button>
        <AdaptiveModal opened={opened} onClose={() => setOpened(false)} title="Reset model settings?">
          <Text size="sm">
            This modal uses the same AdaptiveModal.Actions and CloseButton slots as production forms.
          </Text>
          <AdaptiveModal.Actions>
            <AdaptiveModal.CloseButton onClick={() => setOpened(false)} />
            <Button color="chatbox-brand" onClick={() => setOpened(false)}>
              Save changes
            </Button>
          </AdaptiveModal.Actions>
        </AdaptiveModal>
      </Stack>
    )
  },
}

export const PopoverConfirmStates: StoryObj = {
  name: 'Popover confirm opened and confirm action states',
  parameters: {
    uiInventoryTargets: ['src/renderer/components/common/PopoverConfirm'],
  },
  render: () => <PopoverConfirmFixture />,
}

export const SliderWithInputStates: StoryObj = {
  name: 'Slider with input states',
  parameters: {
    uiInventoryTargets: ['src/renderer/components/common/SliderWithInput'],
  },
  render: () => {
    const [sliderWithInput, setSliderWithInput] = useState<number | undefined>(0.72)

    return (
      <Stack gap="lg">
        <SurfaceLabel
          title="Slider with input"
          description="Actual combined slider and numeric input used by settings."
        />
        <Paper withBorder radius="md" p="md">
          <SliderWithInput value={sliderWithInput} onChange={setSliderWithInput} />
        </Paper>
      </Stack>
    )
  },
}

export const MiniButtonStates: StoryObj = {
  name: 'Mini button enabled and disabled states',
  parameters: {
    uiInventoryTargets: ['src/renderer/components/common/MiniButton'],
  },
  render: () => (
    <Stack gap="lg">
      <SurfaceLabel title="Mini button" description="Actual compact icon action used by attachments." />
      <Paper withBorder radius="md" p="md">
        <Group>
          <MiniButton tooltipTitle="Edit provider">
            <ScalableIcon icon={IconPencil} size={18} />
          </MiniButton>
          <MiniButton disabled tooltipTitle="Disabled refresh">
            <ScalableIcon icon={IconRefresh} size={18} />
          </MiniButton>
        </Group>
      </Paper>
    </Stack>
  ),
}

function PopoverConfirmFixture() {
  const wrapperRef = useRef<HTMLDivElement>(null)
  const [confirmed, setConfirmed] = useState(false)

  useEffect(() => {
    const button = wrapperRef.current?.querySelector('button')
    button?.click()
  }, [])

  return (
    <Stack gap="lg">
      <SurfaceLabel
        title="PopoverConfirm"
        description="Actual confirmation popover that clones its child trigger while preserving the original button behavior."
      />
      <div ref={wrapperRef}>
        <PopoverConfirm
          title="Clear all generated images?"
          confirmButtonText="Clear images"
          confirmButtonColor="red"
          onConfirm={() => setConfirmed(true)}
          withinPortal={false}
        >
          <MuiButton variant="outlined" color="error">
            Clear image cache
          </MuiButton>
        </PopoverConfirm>
      </div>
      <Text size="sm" c="dimmed">
        Confirmed: {confirmed ? 'yes' : 'no'}
      </Text>
    </Stack>
  )
}

function SurfaceLabel({ title, description }: { title: string; description: string }) {
  return (
    <Box>
      <Text fw={700}>{title}</Text>
      <Text size="sm" c="dimmed">
        {description}
      </Text>
    </Box>
  )
}
