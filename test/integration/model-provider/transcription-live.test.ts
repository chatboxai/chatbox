/**
 * Opt-in, billable speech recognition round trips through the OpenAI-compatible transcription path.
 *
 * Required environment:
 * RUN_TRANSCRIPTION_LIVE=1
 * FISH_AUDIO_API_KEY=...   # Fish Audio compatible endpoint
 * GROQ_API_KEY=...         # Groq whisper-large-v3-turbo
 *
 * Run:
 * RUN_MODEL_PROVIDER_TESTS=1 pnpm exec vitest run test/integration/model-provider/transcription-live.test.ts
 */

import { describe, expect, it } from 'vitest'
import TestPlatform from '../../../src/renderer/platform/test_platform'
import FishAudio from '../../../src/shared/providers/definitions/models/fish-audio'
import Groq from '../../../src/shared/providers/definitions/models/groq'
import { encodeWav } from '../../../src/renderer/packages/voice-input/wav'
import { createMockModelDependencies } from '../mocks/model-dependencies'
import { MockSentryAdapter } from '../mocks/sentry'

const shouldRun = process.env.RUN_TRANSCRIPTION_LIVE === '1'

/** One second of a quiet 440 Hz tone: accepted as valid audio, recognized as little or no speech. */
function sampleWav() {
  const samples = new Float32Array(16_000)
  for (let i = 0; i < samples.length; i++) samples[i] = 0.05 * Math.sin((2 * Math.PI * 440 * i) / 16_000)
  return encodeWav(samples)
}

const cases = [
  {
    name: 'Fish Audio',
    apiKey: process.env.FISH_AUDIO_API_KEY?.trim(),
    create: (apiKey: string, dependencies: Awaited<ReturnType<typeof createMockModelDependencies>>) =>
      new FishAudio({ apiKey, model: { modelId: 'fish-audio/transcribe-1', type: 'transcription' } }, dependencies),
  },
  {
    name: 'Groq',
    apiKey: process.env.GROQ_API_KEY?.trim(),
    create: (apiKey: string, dependencies: Awaited<ReturnType<typeof createMockModelDependencies>>) =>
      new Groq({ apiKey, model: { modelId: 'whisper-large-v3-turbo', type: 'transcription' } }, dependencies),
  },
]

describe.runIf(shouldRun)('transcription live round trips', () => {
  for (const testCase of cases) {
    it.runIf(Boolean(testCase.apiKey))(
      `${testCase.name} accepts a WAV upload with a language hint`,
      async () => {
        const dependencies = await createMockModelDependencies(new TestPlatform(), new MockSentryAdapter())
        const model = testCase.create(testCase.apiKey ?? '', dependencies)
        const text = await model.transcribe(sampleWav(), { mediaType: 'audio/wav', language: 'en' })
        expect(typeof text).toBe('string')
      },
      60_000
    )
  }
})
