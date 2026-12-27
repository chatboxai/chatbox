import { afterEach, expect, it } from 'vitest'
import { type NodeSessionRowSqlDatabase, openNodeSessionRowDatabase } from './node-sqlite.test-support'
import { sqlMetadataStringBytes } from './session-row-metadata-sql'

const databases: NodeSessionRowSqlDatabase[] = []
afterEach(() => {
  while (databases.length) databases.pop()?.close()
})

const encoder = new TextEncoder()
function bridgeStringBytes(value: string) {
  const escaped = JSON.stringify(value).replace(
    /[\u007f-￿<>&/'`]/g,
    (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`
  )
  return encoder.encode(escaped).byteLength - 2
}

it('bounds the bridge-escaped size of metadata strings and stays exact for plain text', async () => {
  const database = openNodeSessionRowDatabase()
  databases.push(database)
  const plain = [
    'message-1',
    'a:b.c-d_e',
    '{"facts":{"role":"user","paused":false},"note":"a \\"quoted\\" word"}',
    '#$%()*+,;=?@[]^_{|}~ ',
  ]
  const escaped = ['a/b', 'a<b>&c', "it's", 'a`b', 'é界😀', 'line\nbreak', 'tab\tstop', 'nul\u0000x', 'del\u007f']
  for (const value of [...plain, ...escaped]) {
    const [row] = await database.query<{ bytes: number }>(
      `SELECT ${sqlMetadataStringBytes('value')} AS bytes FROM (SELECT ? AS value)`,
      [value]
    )
    expect(row.bytes, value).toBeGreaterThanOrEqual(bridgeStringBytes(value))
    if (plain.includes(value)) expect(row.bytes, value).toBe(bridgeStringBytes(value))
  }
  const [missing] = await database.query<{ bytes: number }>(`SELECT ${sqlMetadataStringBytes('NULL')} AS bytes`)
  expect(missing.bytes).toBe(0)
})
