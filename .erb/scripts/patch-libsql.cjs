const fs = require('fs')
const path = require('path')

const directRequireBlock = `  return require(\`@libsql/\${target}\`);
`

// Load @libsql/<target> from node_modules; when it is absent, load
// <resources>/libsql/<target>.node, which electron-builder copies in for
// targets that have no npm package (see copy-libsql-native.cjs). A target with
// neither leaves the module without native functions instead of crashing.
const loaderBlock = `  try {
    return require(\`@libsql/\${target}\`);
  } catch (e) {
    const isMissingTarget =
      e?.code === "MODULE_NOT_FOUND" &&
      typeof e?.message === "string" &&
      (e.message.includes(\`@libsql/\${target}\`) || e.message.includes(\`@libsql\\\\\${target}\`));
    if (!isMissingTarget) throw e;
    const bundledBinary = process.resourcesPath
      ? require("path").join(process.resourcesPath, "libsql", \`\${target}.node\`)
      : null;
    if (bundledBinary && require("fs").existsSync(bundledBinary)) {
      return require(bundledBinary);
    }
    console.error(\`[libsql] Native module @libsql/\${target} not found\`);
    return {};
  }
`

const libsqlFiles = ['index.js', 'promise.js']

function patchLibsqlLoaderSource(source) {
  if (source.includes(loaderBlock)) {
    return { state: 'already-patched', source }
  }
  if (!source.includes(directRequireBlock)) {
    return { state: 'skip-unknown', source }
  }
  return { state: 'patched', source: source.replace(directRequireBlock, loaderBlock) }
}

function patchLibsqlFile(filePath) {
  if (!fs.existsSync(filePath)) {
    return 'missing'
  }

  const { state, source } = patchLibsqlLoaderSource(fs.readFileSync(filePath, 'utf8'))
  if (state === 'patched') {
    fs.writeFileSync(filePath, source, 'utf8')
  }
  return state
}

function getCandidateLibsqlDirs(context) {
  const candidates = []
  const appDir =
    context.appDir ||
    context.packager?.appDir ||
    (context.packager?.projectDir && path.join(context.packager.projectDir, 'release', 'app'))

  if (appDir) {
    candidates.push(path.join(appDir, 'node_modules', 'libsql'))
  }

  if (context.appOutDir) {
    const productFilename = context.packager?.appInfo?.productFilename
    if (productFilename) {
      candidates.push(
        path.join(
          context.appOutDir,
          `${productFilename}.app`,
          'Contents',
          'Resources',
          'app.asar.unpacked',
          'node_modules',
          'libsql',
        ),
      )
    }
    candidates.push(path.join(context.appOutDir, 'resources', 'app.asar.unpacked', 'node_modules', 'libsql'))
  }

  return [...new Set(candidates)]
}

exports.default = async function patchLibsql(context) {
  let touched = false

  for (const libsqlDir of getCandidateLibsqlDirs(context)) {
    for (const file of ['index.js', 'promise.js']) {
      const filePath = path.join(libsqlDir, file)
      const state = patchLibsqlFile(filePath)
      if (state === 'patched') {
        touched = true
        console.log(`[patch-libsql] patched ${filePath}`)
      } else if (state === 'already-patched') {
        touched = true
        console.log(`[patch-libsql] already patched ${filePath}`)
      } else if (state === 'skip-unknown') {
        console.warn(`[patch-libsql] skip unknown structure: ${filePath}`)
      }
    }
  }

  if (!touched) {
    throw new Error('[patch-libsql] no libsql files were patched during afterPack — bundle may be missing libsql')
  }
}

exports.patchLibsqlLoaderSource = patchLibsqlLoaderSource

/**
 * CLI mode — patch source files in release/app for local dev.
 * Called from release/app/package.json postinstall.
 */
if (require.main === module) {
  const appDir = path.join(__dirname, '..', '..', 'release', 'app')
  const libsqlDirs = findLibsqlInSource(appDir)
  if (libsqlDirs.length === 0) {
    console.warn('[patch-libsql] no libsql directories found in source, skipping')
    process.exit(0)
  }

  const { touched, hasFailure } = patchAllFiles(libsqlDirs, 'postinstall')

  if (hasFailure) {
    console.warn('[patch-libsql] completed postinstall with some errors')
  }

  if (!touched) {
    console.warn('[patch-libsql] no libsql files patched during postinstall')
  }
}
