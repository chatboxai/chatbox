import { applyTokenUsageRecords, createEmptyTokenUsageLedger, type TokenUsageRecord } from '@shared/token-usage/ledger'
import { readTokenUsageLedger, tokenUsageStorageValues } from '@shared/token-usage/storage'
import { describe, expect, it } from 'vitest'
import { BackupConfigurations, configurationKeys, configurationRecords } from '../backup-v3/layout'
import { parseBackupRecord } from '../backup-v3/schema'
import type { BackupBusinessRecord, BackupManifest } from '../backup-v3/types'
import { createDefaultSettings } from '../domain/settings'
import { InMemoryKeyValueStorage } from '../testing/InMemoryKeyValueStorage'
import { exportGlobals, GLOBAL_KEYS, ImportedGlobals, validateBackupGlobal } from './globals'
import type { BackupHostOptions } from './types'

const manifest: BackupManifest = {
  format: 'chatbox-backup',
  formatVersion: 3,
  layout: 'rows',
  archiveId: 'archive',
  createdAt: '2026-12-02T00:00:00Z',
  producer: 'test',
  selection: { sessions: false, settings: true, copilots: false, credentials: false },
}

const usage: TokenUsageRecord = {
  deviceId: 'phone',
  deviceLabel: 'Android',
  hour: '2026-12-01T03',
  providerId: 'deepseek',
  providerName: 'DeepSeek',
  modelId: 'deepseek-chat',
  callType: 'chat',
  usage: { inputTokens: 500, outputTokens: 50 },
}

type GlobalRecord = Extract<BackupBusinessRecord, { type: 'global' }>

describe('token usage in backups', () => {
  it('stores the usage ledger with the settings configuration and reads it back', () => {
    const ledger = applyTokenUsageRecords(createEmptyTokenUsageLedger(), [usage])
    const record: GlobalRecord = { type: 'global', category: 'token-usage', id: GLOBAL_KEYS.tokenUsage, value: ledger }
    expect(parseBackupRecord(record)).toEqual(record)
    const configurations = new BackupConfigurations(manifest.selection)
    configurations.add({ type: 'global', category: 'settings', id: 'settings', value: {} })
    configurations.add(record)
    const shared = [...configurations.files()].find((file) => file.path === 'session-settings.json')
    expect(shared).toBeDefined()
    if (!shared) return
    expect(configurationKeys(shared.path, shared.value, manifest.selection)).toContain(GLOBAL_KEYS.tokenUsage)
    expect([...configurationRecords(shared.path, shared.value)]).toContainEqual(record)
  })

  it('rejects a malformed usage ledger', () => {
    expect(() =>
      validateBackupGlobal({
        type: 'global',
        category: 'token-usage',
        id: GLOBAL_KEYS.tokenUsage,
        value: { version: 1 },
      })
    ).toThrow()
  })

  it('merges imported usage into the usage already on this device', async () => {
    const storage = new InMemoryKeyValueStorage()
    const local = applyTokenUsageRecords(createEmptyTokenUsageLedger(), [
      { ...usage, deviceId: 'mac', deviceLabel: 'macOS', providerId: 'openai', providerName: 'OpenAI' },
    ])
    for (const [key, value] of tokenUsageStorageValues(local, [])) await storage.set(key, value)
    const imported = applyTokenUsageRecords(createEmptyTokenUsageLedger(), [
      usage,
      usage,
      { ...usage, hour: '2026-11-30T20' },
    ])
    const globals = new ImportedGlobals({ ...manifest, selection: { ...manifest.selection, settings: false } }, storage)
    globals.append({ type: 'global', category: 'token-usage', id: GLOBAL_KEYS.tokenUsage, value: imported })
    const values = await globals.prepare()
    expect([...values.keys()]).toEqual([GLOBAL_KEYS.tokenUsage, 'token-usage:2026-11', 'token-usage:2026-12'])
    const restored = await readTokenUsageLedger(async (key) => values.get(key) ?? null)
    expect(restored.ledger).toEqual({
      version: 1,
      devices: { mac: local.devices.mac, phone: imported.devices.phone },
      providerNames: { openai: 'OpenAI', deepseek: 'DeepSeek' },
    })
  })

  it('exports the usage of every stored month as one ledger', async () => {
    const storage = new InMemoryKeyValueStorage()
    const ledger = applyTokenUsageRecords(createEmptyTokenUsageLedger(), [usage, { ...usage, hour: '2026-11-30T20' }])
    for (const [key, value] of tokenUsageStorageValues(ledger, [])) await storage.set(key, value)
    const options = { storage, getSettings: () => createDefaultSettings() } as unknown as BackupHostOptions
    const records: GlobalRecord[] = []
    for await (const record of exportGlobals(options, manifest.selection)) records.push(record)
    expect(records.filter((record) => record.category === 'token-usage')).toEqual([
      { type: 'global', category: 'token-usage', id: GLOBAL_KEYS.tokenUsage, value: ledger },
    ])
  })
})
