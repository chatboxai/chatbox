import { ModelProviderEnum } from '@shared/types'
import { describe, expect, it } from 'vitest'
import { formatServiceAddress, getLocalService, getServiceBaseUrl, getServiceLocation } from './services'

describe('getServiceLocation', () => {
  it.each([
    'http://127.0.0.1:11434',
    'http://localhost:1234/v1',
    '127.0.0.1:11434',
    'http://127.0.1.1:8080',
    'http://[::1]:11434',
    'http://0.0.0.0:11434',
  ])('treats %s as this device', (host) => {
    expect(getServiceLocation(host)).toBe('local')
  })

  it.each(['http://192.168.1.20:1234', 'https://ollama.example.com', 'gpu-box:11434'])(
    'treats %s as a remote server',
    (host) => {
      expect(getServiceLocation(host)).toBe('remote')
    }
  )

  it.each([undefined, '', '   ', 'http://'])('reports %s as unknown', (host) => {
    expect(getServiceLocation(host)).toBe('unknown')
  })
})

describe('getServiceBaseUrl', () => {
  it('strips the OpenAI-compatible path and trailing slashes', () => {
    expect(getServiceBaseUrl('http://127.0.0.1:1234/v1/')).toBe('http://127.0.0.1:1234')
    expect(getServiceBaseUrl('http://127.0.0.1:11434/')).toBe('http://127.0.0.1:11434')
  })

  it('adds a scheme when missing', () => {
    expect(getServiceBaseUrl('192.168.1.20:11434')).toBe('http://192.168.1.20:11434')
  })
})

describe('formatServiceAddress', () => {
  it('shows host and port only', () => {
    expect(formatServiceAddress('http://127.0.0.1:11434/v1')).toBe('127.0.0.1:11434')
  })
})

describe('getLocalService', () => {
  it('builds the command that adds a model back to each service', () => {
    expect(getLocalService(ModelProviderEnum.Ollama)?.addModelCommand('nomic-embed-text')).toBe(
      'ollama pull nomic-embed-text'
    )
    expect(getLocalService(ModelProviderEnum.LMStudio)?.addModelCommand('text-embedding-nomic')).toBe(
      'lms get text-embedding-nomic'
    )
  })

  it('returns undefined for other providers', () => {
    expect(getLocalService(ModelProviderEnum.OpenAI)).toBeUndefined()
  })
})
