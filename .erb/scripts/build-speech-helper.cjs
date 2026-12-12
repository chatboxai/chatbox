const { execFileSync } = require('child_process')
const fs = require('fs')
const path = require('path')

const sourceDir = path.join(__dirname, '..', '..', 'native', 'macos-speech')
const outputPath = path.join(sourceDir, 'build', 'chatbox-speech')

/** Builds the universal macOS speech helper with swiftc. Other hosts skip it: the helper only ships in macOS packages. */
function buildSpeechHelper() {
  if (process.platform !== 'darwin') {
    console.log('[build-speech-helper] skipped: requires macOS')
    return null
  }
  const buildDir = path.dirname(outputPath)
  fs.mkdirSync(buildDir, { recursive: true })
  const slices = ['arm64', 'x86_64'].map((arch) => {
    const slice = path.join(buildDir, `chatbox-speech-${arch}`)
    execFileSync(
      'xcrun',
      [
        'swiftc',
        '-O',
        '-swift-version',
        '5',
        '-parse-as-library',
        '-target',
        `${arch}-apple-macos11.0`,
        '-Xlinker',
        '-sectcreate',
        '-Xlinker',
        '__TEXT',
        '-Xlinker',
        '__info_plist',
        '-Xlinker',
        path.join(sourceDir, 'Info.plist'),
        path.join(sourceDir, 'main.swift'),
        '-o',
        slice,
      ],
      { stdio: 'inherit' }
    )
    return slice
  })
  execFileSync('lipo', ['-create', ...slices, '-output', outputPath], { stdio: 'inherit' })
  for (const slice of slices) fs.rmSync(slice)
  console.log(`[build-speech-helper] built ${outputPath} (${fs.statSync(outputPath).size} bytes)`)
  return outputPath
}

exports.speechHelperOutputPath = outputPath
exports.buildSpeechHelper = buildSpeechHelper

if (require.main === module) buildSpeechHelper()
