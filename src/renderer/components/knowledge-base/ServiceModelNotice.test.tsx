// @vitest-environment jsdom
import { MantineProvider } from '@mantine/core'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { LOCAL_SERVICES } from '@/packages/local-models/services'
import type { ServiceModelAvailability } from '@/packages/local-models/use-local-services'

const mocks = vi.hoisted(() => ({
  availability: { state: 'not-service-model' } as ServiceModelAvailability,
  recheck: vi.fn(),
  copy: vi.fn(),
  openLink: vi.fn(),
}))

vi.mock('@/packages/local-models/use-local-services', () => ({
  useServiceModelAvailability: () => ({ availability: mocks.availability, recheck: mocks.recheck, isChecking: false }),
}))
vi.mock('@/packages/navigator', () => ({ copyToClipboard: mocks.copy }))
vi.mock('@/platform', () => ({ default: { openLink: mocks.openLink } }))
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, string>) =>
      key.replace(/{{(\w+)}}/g, (_match, name: string) => options?.[name] ?? ''),
  }),
}))

import { ServiceModelNotice } from './ServiceModelNotice'

Object.defineProperty(window, 'matchMedia', {
  value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
})

const [ollama] = LOCAL_SERVICES

function renderNotice() {
  return render(
    <MantineProvider>
      <ServiceModelNotice embeddingModel="ollama:nomic-embed-text" />
    </MantineProvider>
  )
}

beforeEach(() => {
  vi.clearAllMocks()
})

afterEach(() => {
  cleanup()
})

it('renders nothing while the model is available', () => {
  mocks.availability = { state: 'available', service: ollama, modelId: 'nomic-embed-text' }
  renderNotice()
  expect(screen.queryByText('Model unavailable')).toBeNull()
  expect(screen.queryByRole('button')).toBeNull()
})

it('asks the user to open the service when it is not running', () => {
  mocks.availability = { state: 'service-unreachable', service: ollama, modelId: 'nomic-embed-text' }
  renderNotice()
  expect(
    screen.getByText(
      "This knowledge base uses nomic-embed-text from Ollama, and Ollama isn't running. Open Ollama first."
    )
  ).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  expect(mocks.recheck).toHaveBeenCalledTimes(1)
})

it('offers the command and docs to add a missing model back', () => {
  mocks.availability = { state: 'model-missing', service: ollama, modelId: 'nomic-embed-text' }
  renderNotice()
  expect(screen.getByText('Model unavailable')).toBeTruthy()
  expect(screen.getByText('ollama pull nomic-embed-text')).toBeTruthy()

  fireEvent.click(screen.getByRole('button', { name: 'Copy' }))
  expect(mocks.copy).toHaveBeenCalledWith('ollama pull nomic-embed-text')

  fireEvent.click(screen.getByRole('button', { name: 'Ollama docs ↗' }))
  expect(mocks.openLink).toHaveBeenCalledWith('https://docs.ollama.com')
})
