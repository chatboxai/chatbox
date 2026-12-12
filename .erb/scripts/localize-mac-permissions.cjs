const fs = require('fs')
const path = require('path')

const PERMISSION_STRINGS = {
  zh_CN: {
    NSMicrophoneUsageDescription: 'Chatbox 使用麦克风进行语音输入。',
    NSSpeechRecognitionUsageDescription: 'Chatbox 在这台 Mac 上将你的语音输入转换为文字。',
  },
  zh_TW: {
    NSMicrophoneUsageDescription: 'Chatbox 使用麥克風進行語音輸入。',
    NSSpeechRecognitionUsageDescription: 'Chatbox 在這台 Mac 上將你的語音輸入轉換為文字。',
  },
}

function toInfoPlistStrings(strings) {
  return Object.entries(strings)
    .map(([key, value]) => `"${key}" = "${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}";\n`)
    .join('')
}

/** Writes localized macOS permission prompts into the app's .lproj folders before signing. */
async function localizeMacPermissions(context) {
  if (context.electronPlatformName !== 'darwin') return
  const resourcesDir = context.packager.getResourcesDir(context.appOutDir)
  for (const [lproj, strings] of Object.entries(PERMISSION_STRINGS)) {
    const dir = path.join(resourcesDir, `${lproj}.lproj`)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'InfoPlist.strings'), toInfoPlistStrings(strings))
  }
  console.log(`[localize-mac-permissions] wrote InfoPlist.strings for ${Object.keys(PERMISSION_STRINGS).join(', ')}`)
}

exports.toInfoPlistStrings = toInfoPlistStrings
exports.default = localizeMacPermissions
