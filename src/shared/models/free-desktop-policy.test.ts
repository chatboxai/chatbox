import { describe, expect, it } from 'vitest'
import { assertFreeDesktopProvider, isAllowedDesktopModel, isLocalInferenceHost } from './free-desktop-policy'

describe('free desktop inference policy', () => {
  it('accepts free OpenRouter IDs and rejects paid or automatic paid routing', () => {
    expect(isAllowedDesktopModel('openrouter', 'openrouter/free')).toBe(true)
    expect(isAllowedDesktopModel('openrouter', 'vendor/model:free')).toBe(true)
    for (const id of ['openrouter/auto', 'openai/gpt-4o', 'vendor/model']) {
      expect(isAllowedDesktopModel('openrouter', id)).toBe(false)
    }
  })

  it('accepts loopback local servers and rejects external destinations', () => {
    for (const host of ['http://127.0.0.1:11434', 'http://localhost:1234', 'http://[::1]:11434']) {
      expect(isLocalInferenceHost(host)).toBe(true)
    }
    for (const host of ['https://ollama.com', 'http://localhost.example.com', 'http://127.0.0.1@example.com']) {
      expect(isLocalInferenceHost(host)).toBe(false)
    }
  })

  it('rejects cloud Ollama tags and disallowed providers', () => {
    expect(isAllowedDesktopModel('ollama', 'gemma3:1b')).toBe(true)
    expect(isAllowedDesktopModel('ollama', 'gpt-oss:120b-cloud')).toBe(false)
    expect(isAllowedDesktopModel('ollama', 'qwen3:cloud')).toBe(false)
    expect(() => assertFreeDesktopProvider('chatbox-ai', 'https://chatboxai.app', 'chatboxai-4')).toThrow()
    expect(() => assertFreeDesktopProvider('openai', 'https://api.openai.com', 'gpt-4o')).toThrow()
    expect(() => assertFreeDesktopProvider('ollama', 'http://127.0.0.1:11434', 'gemma3:1b', true)).toThrow()
    expect(() => assertFreeDesktopProvider('openrouter', 'https://example.com', 'openrouter/free')).toThrow()
    expect(() => assertFreeDesktopProvider('ollama', 'http://127.0.0.1:11434', 'gemma3:1b')).not.toThrow()
    expect(() => assertFreeDesktopProvider('lm-studio', 'http://127.0.0.1:1234', 'local-model')).not.toThrow()
    expect(() => assertFreeDesktopProvider('openrouter', 'https://openrouter.ai/api/v1', 'openrouter/free')).not.toThrow()
  })
})
