const fs = require('fs')
const path = require('path')
const { buildSpeechHelper, speechHelperOutputPath } = require('./build-speech-helper.cjs')

/** Copies the macOS speech helper into Resources/speech so electron-builder signs and notarizes it with the app. */
async function copySpeechHelper(context) {
  if (context.electronPlatformName !== 'darwin') return
  if (!fs.existsSync(speechHelperOutputPath)) buildSpeechHelper()
  const resourcesDir = context.packager.getResourcesDir(context.appOutDir)
  const target = path.join(resourcesDir, 'speech', 'chatbox-speech')
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.copyFileSync(speechHelperOutputPath, target)
  fs.chmodSync(target, 0o755)
  console.log(`[copy-speech-helper] copied ${fs.statSync(target).size} bytes to ${target}`)
}

exports.default = copySpeechHelper
