import { ON_DEVICE_EMBEDDING_MODEL_STRING } from '@shared/on-device-embedding'
import { describe, expect, it } from 'vitest'
import { isOnDeviceModelString, onDeviceEmbeddingOptionGroups } from './on-device-embedding'

const installed = { supported: true, installed: true }
const missing = { supported: true, installed: false }

describe('onDeviceEmbeddingOptionGroups', () => {
  it('offers the downloaded model in its own group', () => {
    expect(onDeviceEmbeddingOptionGroups(installed, [], 'Downloaded by Chatbox')).toEqual([
      {
        group: 'Downloaded by Chatbox',
        items: [{ label: 'Downloaded by Chatbox | Multilingual E5 Small', value: ON_DEVICE_EMBEDDING_MODEL_STRING }],
      },
    ])
  })

  it('leaves out a model that is not downloaded', () => {
    expect(onDeviceEmbeddingOptionGroups(missing, [], 'Downloaded by Chatbox')).toEqual([])
    expect(onDeviceEmbeddingOptionGroups(undefined, [], 'Downloaded by Chatbox')).toEqual([])
  })

  it('keeps the option for knowledge bases that already use the model', () => {
    expect(
      onDeviceEmbeddingOptionGroups(missing, [ON_DEVICE_EMBEDDING_MODEL_STRING], 'Downloaded by Chatbox')
    ).toHaveLength(1)
  })
})

describe('isOnDeviceModelString', () => {
  it('matches only on-device model strings', () => {
    expect(isOnDeviceModelString(ON_DEVICE_EMBEDDING_MODEL_STRING)).toBe(true)
    expect(isOnDeviceModelString('ollama:nomic-embed-text')).toBe(false)
    expect(isOnDeviceModelString(undefined)).toBe(false)
  })
})
