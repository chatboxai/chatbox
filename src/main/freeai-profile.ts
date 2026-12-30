import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import { CHATBOX_QA_PREFLIGHT } from './qa-preflight'

// Run before database migrations, the settings store and the first browser session.
if (!CHATBOX_QA_PREFLIGHT.paths) {
  const profile = join(app.getPath('appData'), 'FreeAI Desk', 'Profile-v1')
  mkdirSync(profile, { recursive: true })
  app.setPath('userData', profile)
  app.setPath('sessionData', profile)
}
