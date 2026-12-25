import type { ModalProps as MantineModalProps } from '@mantine/core'
import { Button, type ButtonProps, Flex, Stack, Text } from '@mantine/core'
import type { HTMLAttributes, ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Drawer } from 'vaul'
import { useIsSmallScreen } from '@/hooks/useScreenChange'
import { Modal, useOverlayManager } from '../layout/Overlay'

export interface AdaptiveModalProps extends Omit<MantineModalProps, 'opened' | 'onClose'> {
  dismissible?: boolean
  opened: boolean
  onClose: () => void
}

export function AdaptiveModal({
  dismissible = true,
  opened,
  onClose,
  onExitTransitionEnd,
  children,
  title,
  ...props
}: AdaptiveModalProps) {
  const isSmallScreen = useIsSmallScreen()
  useOverlayManager(isSmallScreen && opened)

  if (isSmallScreen) {
    return (
      <Drawer.Root
        dismissible={dismissible}
        open={opened}
        onOpenChange={(open) => !open && onClose()}
        noBodyStyles
        repositionInputs={false}
      >
        <Drawer.Portal>
          <Drawer.Overlay className="fixed inset-0 bg-chatbox-background-mask-overlay" />
          <Drawer.Content
            aria-describedby={undefined}
            className="flex flex-col h-fit fixed bottom-0 left-0 right-0 outline-none bg-chatbox-background-primary rounded-t-lg"
            onAnimationEnd={(event) => {
              if (event.target === event.currentTarget && !opened) onExitTransitionEnd?.()
            }}
          >
            {dismissible && <Drawer.Handle />}
            <Stack gap="md" p="sm" className="min-h-0 max-h-[85vh] overflow-y-auto">
              {title && typeof title === 'string' && (
                <Drawer.Title asChild>
                  <Text size="md" fw={600} className="text-center">
                    {title}
                  </Text>
                </Drawer.Title>
              )}
              {title && typeof title !== 'string' && (
                <Drawer.Title asChild>
                  <div>{title}</div>
                </Drawer.Title>
              )}
              {children}
            </Stack>
            <div className="h-[--mobile-safe-area-inset-bottom] min-h-4" />
          </Drawer.Content>
        </Drawer.Portal>
      </Drawer.Root>
    )
  }

  return (
    <Modal
      {...(!dismissible && { closeOnEscape: false, closeOnClickOutside: false, withCloseButton: false })}
      opened={opened}
      onClose={onClose}
      onExitTransitionEnd={onExitTransitionEnd}
      title={title}
      {...props}
    >
      {children}
    </Modal>
  )
}

function AdaptiveModalActions({ children }: { children: ReactNode }) {
  const isSmallScreen = useIsSmallScreen()

  if (isSmallScreen) {
    return (
      <Stack gap="xs" mt="md" className="flex-col-reverse">
        {children}
      </Stack>
    )
  }

  return (
    <Flex gap="md" mt="md" justify="flex-end" align="center">
      {children}
    </Flex>
  )
}

AdaptiveModal.Actions = AdaptiveModalActions

function AdaptiveModalCloseButton(props: ButtonProps & HTMLAttributes<HTMLButtonElement>) {
  const isSmallScreen = useIsSmallScreen()
  const { t } = useTranslation()
  if (isSmallScreen) {
    return null
  }

  return (
    <Button color="chatbox-gray" variant="light" {...props}>
      {props.children || t('Cancel')}
    </Button>
  )
}

AdaptiveModal.CloseButton = AdaptiveModalCloseButton
