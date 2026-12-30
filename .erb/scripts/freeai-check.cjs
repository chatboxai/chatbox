const fs = require('node:fs')
const path = require('node:path')

module.exports = async function check(dir) {
  for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, item.name)
    if (item.isDirectory()) await check(file)
    if (!item.isFile()) continue
    let tail = ''
    for await (const chunk of fs.createReadStream(file)) {
      const data = tail + chunk.toString('latin1')
      if (/sk-or-v1-[a-zA-Z0-9_-]{32,}/.test(data)) {
        throw new Error('FreeAI Desk packaging stopped: possible OpenRouter credential in output.')
      }
      tail = data.slice(-96)
    }
  }
}
