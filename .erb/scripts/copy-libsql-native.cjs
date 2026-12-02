const fs = require('fs')
const path = require('path')
const { Arch } = require('builder-util')

// libsql publishes no npm package for these targets; the repository vendors a
// binary built from the same libsql-js release (see
// docs/technical/libsql-win32-arm64.md).
// The patched libsql loader (patch-libsql.cjs) reads it from
// <resources>/libsql/<target>.node.
const vendoredTargets = {
  'win32-arm64': 'win32-arm64-msvc',
}

function getLibsqlTarget(context) {
  const arch = typeof context.arch === 'number' ? Arch[context.arch] : context.arch
  return vendoredTargets[`${context.electronPlatformName}-${arch}`] ?? null
}

function getLibsqlNativeSourcePath(target, projectDir) {
  return path.join(projectDir, 'native', `libsql-${target}`, 'index.node')
}

function getLibsqlNativeTargetPath(context, target) {
  const resourcesDir = context.packager?.getResourcesDir?.(context.appOutDir)
  if (!resourcesDir) {
    throw new Error('[copy-libsql-native] electron-builder resources directory is unavailable')
  }
  return path.join(resourcesDir, 'libsql', `${target}.node`)
}

async function copyLibsqlNative(context, options = {}) {
  const target = getLibsqlTarget(context)
  if (!target) return

  const projectDir = options.projectDir || path.join(__dirname, '..', '..')
  const source = getLibsqlNativeSourcePath(target, projectDir)
  const destination = getLibsqlNativeTargetPath(context, target)

  if (!fs.existsSync(source)) {
    throw new Error(`[copy-libsql-native] vendored libsql binary is missing: ${source}`)
  }

  fs.mkdirSync(path.dirname(destination), { recursive: true })
  fs.copyFileSync(source, destination)
  fs.copyFileSync(path.join(path.dirname(source), 'LICENSE'), path.join(path.dirname(destination), 'LICENSE.libsql-js'))

  const size = fs.statSync(destination).size
  if (size < 1024 * 1024) {
    throw new Error(`[copy-libsql-native] copied binary is unexpectedly small (${size} bytes): ${destination}`)
  }
  console.log(`[copy-libsql-native] copied ${target} (${size} bytes) to ${destination}`)
}

exports.default = copyLibsqlNative
exports.getLibsqlTarget = getLibsqlTarget
exports.getLibsqlNativeSourcePath = getLibsqlNativeSourcePath
exports.getLibsqlNativeTargetPath = getLibsqlNativeTargetPath
