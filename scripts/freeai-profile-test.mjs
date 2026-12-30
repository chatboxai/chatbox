import assert from 'node:assert/strict'
import { sessionCodec } from '../src/main/freeai-session.ts'
import check from '../.erb/scripts/freeai-check.cjs'
import { mkdtempSync,writeFileSync,rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const fake = ['sk','or','v1','x'.repeat(64)].join('-')
const codec = sessionCodec()
const sample = {settings:{providers:{openrouter:{apiKey:fake}}}, theme:'dark'}
const raw = codec.serialize(sample)
assert(!raw.includes(fake))
assert.deepEqual(codec.deserialize(raw),sample)
assert.equal(sessionCodec().deserialize(raw).settings.providers.openrouter.apiKey,'')
assert.equal(sessionCodec().deserialize(JSON.stringify(sample)).settings.providers.openrouter.apiKey,'')
codec.serialize({})
assert.equal(codec.deserialize(raw).settings.providers.openrouter.apiKey,'')
const dir=mkdtempSync(join(tmpdir(),'freeai-check-'))
try {
  writeFileSync(join(dir,'app.asar'),raw)
  await check(dir)
  writeFileSync(join(dir,'app.asar'),' '.repeat(65530)+fake)
  await assert.rejects(check(dir),/packaging stopped/)
} finally {rmSync(dir,{recursive:true})}
