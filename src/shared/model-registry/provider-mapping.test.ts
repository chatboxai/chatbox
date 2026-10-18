import { describe, expect, it } from 'vitest'
import '../providers/builtin-registration'
import { getAllProviders } from '../providers/registry'
import { PROVIDER_ID_MAP } from './provider-mapping'

describe('models.dev provider mapping', () => {
  it('matches the catalog each provider definition declares', () => {
    const declared = Object.fromEntries(
      getAllProviders()
        .filter((definition) => definition.modelsDevProviderId)
        .map((definition) => [definition.id, definition.modelsDevProviderId])
    )
    expect(declared).toEqual(PROVIDER_ID_MAP)
  })
})
