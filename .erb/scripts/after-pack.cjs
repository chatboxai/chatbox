const patchLibsql = require('./patch-libsql.cjs')
const runtimeDeps = require('./runtime-deps.cjs')
const copyRipgrep = require('./copy-ripgrep.cjs')
const copySpeechHelper = require('./copy-speech-helper.cjs')
const localizeMacPermissions = require('./localize-mac-permissions.cjs')
const copyLibsqlNative = require('./copy-libsql-native.cjs')
const copyVcRuntime = require('./copy-vc-runtime.cjs')

exports.default = async function afterPack(context) {
  await copyRipgrep.default(context)
  await copySpeechHelper.default(context)
  await localizeMacPermissions.default(context)
  await copyLibsqlNative.default(context)
  await patchLibsql.default(context)
  copyVcRuntime.default(context)
  runtimeDeps.ensureUnpackedRuntimeDeps(context)
  await runtimeDeps.default(context)
  await require('./freeai-check.cjs')(context.appOutDir)
}
