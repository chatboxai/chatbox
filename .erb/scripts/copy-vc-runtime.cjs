const { execFileSync } = require('node:child_process')
const { copyFileSync, existsSync, readdirSync, readFileSync } = require('node:fs')
const path = require('node:path')
const { Arch } = require('builder-util')

const dllName = 'vcruntime140.dll'

// Node loads native modules with LoadLibraryExW(LOAD_WITH_ALTERED_SEARCH_PATH),
// which resolves their DLL imports from the module's own directory, not the
// directory containing Chatbox.exe. Each libsql binary therefore gets its own copy.
const libsqlBinaries = {
  x64: (resourcesDir) =>
    path.join(resourcesDir, 'app.asar.unpacked', 'node_modules', '@libsql', 'win32-x64-msvc', 'index.node'),
  arm64: (resourcesDir) => path.join(resourcesDir, 'libsql', 'win32-arm64-msvc.node'),
}

function getTargetArch(context) {
  const arch = typeof context.arch === 'number' ? Arch[context.arch] : context.arch
  if (context.electronPlatformName !== 'win32' || !libsqlBinaries[arch]) {
    return null
  }
  return arch
}

function findRedistDirectory() {
  if (process.env.VCToolsRedistDir) {
    return process.env.VCToolsRedistDir
  }

  const programFiles = process.env['ProgramFiles(x86)']
  if (!programFiles) {
    throw new Error(
      '[copy-vc-runtime] Set VCToolsRedistDir to the Visual C++ redistributable directory to package Windows.',
    )
  }

  const vswhere = path.join(programFiles, 'Microsoft Visual Studio', 'Installer', 'vswhere.exe')
  const installationPath = execFileSync(
    vswhere,
    [
      '-latest',
      '-products',
      '*',
      '-requires',
      'Microsoft.VisualStudio.Component.VC.Redist.14.Latest',
      '-property',
      'installationPath',
    ],
    { encoding: 'utf8' },
  ).trim()
  if (!installationPath) {
    throw new Error(
      '[copy-vc-runtime] Install the Visual C++ Redistributable component in Visual Studio to package Windows.',
    )
  }

  const vcDirectory = path.join(installationPath, 'VC')
  const version = readFileSync(
    path.join(vcDirectory, 'Auxiliary', 'Build', 'Microsoft.VCRedistVersion.default.txt'),
    'utf8',
  ).trim()
  return path.join(vcDirectory, 'Redist', 'MSVC', version)
}

function findCrtDllPath(redistDir, arch) {
  const archDir = path.join(redistDir, arch)
  const crtDirs = existsSync(archDir)
    ? readdirSync(archDir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && /^Microsoft\.VC\d+\.CRT$/i.test(entry.name))
        .map((entry) => ({
          name: entry.name,
          version: Number(entry.name.match(/^Microsoft\.VC(\d+)\.CRT$/i)[1]),
        }))
        .sort((a, b) => b.version - a.version)
    : []

  for (const dir of crtDirs) {
    const candidate = path.join(archDir, dir.name, dllName)
    if (existsSync(candidate)) {
      return candidate
    }
  }

  throw new Error(`[copy-vc-runtime] Could not find ${dllName} under ${archDir} (Microsoft.VC*.CRT).`)
}

function copyVcRuntime(context, options = {}) {
  const arch = getTargetArch(context)
  if (!arch) return

  const resourcesDir = context.packager?.getResourcesDir?.(context.appOutDir)
  if (!resourcesDir) {
    throw new Error('[copy-vc-runtime] electron-builder resources directory is unavailable')
  }

  const libsqlBinary = libsqlBinaries[arch](resourcesDir)
  if (!existsSync(libsqlBinary)) {
    throw new Error(`[copy-vc-runtime] libsql native module is missing from the package: ${libsqlBinary}`)
  }

  // Opt-in local builds rely on the host runtime. Never redistribute System32 files.
  if (process.env.FREEAI_USE_SYSTEM_CRT === '1') {
    if (process.platform !== 'win32' || arch !== 'x64' || process.arch !== arch) {
      throw new Error('[copy-vc-runtime] System runtime mode requires an x64 Windows host and target.')
    }
    const systemDll = path.join(process.env.SystemRoot, 'System32', dllName)
    if (!existsSync(systemDll)) {
      throw new Error('[copy-vc-runtime] Install Microsoft Visual C++ Redistributable x64 and retry.')
    }
    console.warn('[copy-vc-runtime] Using system runtime. Target PCs require Visual C++ Redistributable x64.')
    return
  }

  const dllPath = findCrtDllPath(options.redistDir || findRedistDirectory(), arch)
  const destination = path.join(path.dirname(libsqlBinary), dllName)
  copyFileSync(dllPath, destination)
  console.log(`[copy-vc-runtime] copied ${dllPath} to ${destination}`)
}

exports.default = copyVcRuntime
