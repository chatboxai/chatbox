import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { afterEach, describe, expect, test } from 'vitest'

interface PackContext {
  arch: number
  electronPlatformName: string
  appOutDir: string
  packager: { getResourcesDir: (appOutDir: string) => string }
}

interface PatchLibsqlModule {
  patchLibsqlLoaderSource: (source: string) => { state: string; source: string }
}

interface CopyLibsqlNativeModule {
  default: (context: PackContext, options?: { projectDir?: string }) => Promise<void>
  getLibsqlTarget: (context: PackContext) => string | null
  getLibsqlNativeSourcePath: (target: string, projectDir: string) => string
  getLibsqlNativeTargetPath: (context: PackContext, target: string) => string
}

const require = createRequire(import.meta.url)
const { patchLibsqlLoaderSource } = require('../../.erb/scripts/patch-libsql.cjs') as PatchLibsqlModule
const copyLibsqlNative = require('../../.erb/scripts/copy-libsql-native.cjs') as CopyLibsqlNativeModule

const projectDir = path.join(__dirname, '..', '..')
const vendoredDir = path.join(projectDir, 'native', 'libsql-win32-arm64-msvc')
const archX64 = 1
const archArm64 = 3
const temporaryDirectories: string[] = []

const upstreamLoaderSource = `"use strict";
function requireNative() {
  let target = currentTarget();
  return require(\`@libsql/\${target}\`);
}
module.exports = requireNative();
`

function makeTemporaryDirectory(prefix: string) {
  const directory = mkdtempSync(path.join(tmpdir(), prefix))
  temporaryDirectories.push(directory)
  return directory
}

function createContext(platform: string, arch: number, root: string): PackContext {
  return {
    arch,
    electronPlatformName: platform,
    appOutDir: path.join(root, 'app-out'),
    packager: { getResourcesDir: (output) => path.join(output, 'resources') },
  }
}

function runLoader(source: string, options: { resourcesPath?: string; installedTargets?: string[] }) {
  const requested: string[] = []
  const fakeRequire = (id: string) => {
    requested.push(id)
    if (id === 'path') return path
    if (id === 'fs') return { existsSync: (file: string) => require('node:fs').existsSync(file) }
    if (id.startsWith('@libsql/')) {
      if (options.installedTargets?.includes(id)) return { source: id }
      const error = new Error(`Cannot find module '${id}'`) as Error & { code: string }
      error.code = 'MODULE_NOT_FOUND'
      throw error
    }
    return { source: id }
  }
  const module = { exports: {} as unknown }
  vm.runInNewContext(source, {
    require: fakeRequire,
    module,
    console: { error: () => {} },
    currentTarget: () => 'win32-arm64-msvc',
    process: { resourcesPath: options.resourcesPath },
  })
  return { exports: module.exports, requested }
}

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

describe('libsql native loader patch', () => {
  test('loads the binary from the packaged resources when no npm package exists for the target', () => {
    const resourcesPath = makeTemporaryDirectory('chatbox-libsql-resources-')
    const binary = path.join(resourcesPath, 'libsql', 'win32-arm64-msvc.node')
    mkdirSync(path.dirname(binary), { recursive: true })
    writeFileSync(binary, '')

    const { source, state } = patchLibsqlLoaderSource(upstreamLoaderSource)
    expect(state).toBe('patched')
    const result = runLoader(source, { resourcesPath })

    expect(result.exports).toEqual({ source: binary })
  })

  test('prefers the installed npm package for the target', () => {
    const { source } = patchLibsqlLoaderSource(upstreamLoaderSource)
    const result = runLoader(source, { installedTargets: ['@libsql/win32-arm64-msvc'] })

    expect(result.exports).toEqual({ source: '@libsql/win32-arm64-msvc' })
  })

  test('is idempotent', () => {
    const once = patchLibsqlLoaderSource(upstreamLoaderSource).source
    expect(patchLibsqlLoaderSource(once)).toEqual({ state: 'already-patched', source: once })
  })

  test('the pnpm patch applies the same loader as the packaging patch', () => {
    const patchFile = readFileSync(path.join(projectDir, 'patches', 'libsql@0.5.22.patch'), 'utf8')
    const expectedAddedLines = patchLibsqlLoaderSource(upstreamLoaderSource)
      .source.split('\n')
      .filter((line) => !upstreamLoaderSource.split('\n').includes(line))
    const fileSections = patchFile.split(/^diff --git /m).filter(Boolean)

    expect(fileSections.map((section) => section.split(' ')[0])).toEqual(['a/index.js', 'a/promise.js'])
    for (const section of fileSections) {
      const addedLines = section
        .split('\n')
        .filter((line) => line.startsWith('+') && !line.startsWith('+++'))
        .map((line) => line.slice(1))
      expect(addedLines).toEqual(expectedAddedLines)
    }
  })
})

describe('copy-libsql-native afterPack helper', () => {
  test('selects the vendored binary only for Windows ARM64', () => {
    const root = '/tmp/app'
    expect(copyLibsqlNative.getLibsqlTarget(createContext('win32', archArm64, root))).toBe('win32-arm64-msvc')
    expect(copyLibsqlNative.getLibsqlTarget(createContext('win32', archX64, root))).toBeNull()
    expect(copyLibsqlNative.getLibsqlTarget(createContext('darwin', archArm64, root))).toBeNull()
    expect(copyLibsqlNative.getLibsqlTarget(createContext('linux', archArm64, root))).toBeNull()
  })

  test('copies the vendored binary into the packaged resources directory', async () => {
    const root = makeTemporaryDirectory('chatbox-libsql-pack-')
    const context = createContext('win32', archArm64, root)
    const source = copyLibsqlNative.getLibsqlNativeSourcePath('win32-arm64-msvc', root)
    mkdirSync(path.dirname(source), { recursive: true })
    writeFileSync(source, new Uint8Array(1024 * 1024).fill(7))
    writeFileSync(path.join(path.dirname(source), 'LICENSE'), 'MIT')

    await copyLibsqlNative.default(context, { projectDir: root })

    const target = copyLibsqlNative.getLibsqlNativeTargetPath(context, 'win32-arm64-msvc')
    expect(target).toBe(path.join(root, 'app-out', 'resources', 'libsql', 'win32-arm64-msvc.node'))
    expect(statSync(target).size).toBe(1024 * 1024)
    expect(readFileSync(path.join(path.dirname(target), 'LICENSE.libsql-js'), 'utf8')).toBe('MIT')
  })

  test('copies nothing for targets with an npm package', async () => {
    const root = makeTemporaryDirectory('chatbox-libsql-pack-')
    await copyLibsqlNative.default(createContext('win32', archX64, root), { projectDir: root })
    expect(() => statSync(path.join(root, 'app-out', 'resources', 'libsql'))).toThrow()
  })
})

describe('vendored Windows ARM64 libsql binary', () => {
  const packageJson = JSON.parse(readFileSync(path.join(vendoredDir, 'package.json'), 'utf8')) as {
    version: string
    sha256: string
  }

  test('matches the libsql version the app installs', () => {
    const appPackageJson = JSON.parse(
      readFileSync(path.join(projectDir, 'release', 'app', 'package.json'), 'utf8')
    ) as {
      overrides: Record<string, string>
    }
    expect(packageJson.version).toBe(appPackageJson.overrides.libsql)
  })

  test('is an ARM64 Windows DLL with the recorded checksum', () => {
    const binary = readFileSync(path.join(vendoredDir, 'index.node'))
    const peHeaderOffset = binary.readUInt32LE(0x3c)
    expect(binary.subarray(0, 2).toString('latin1')).toBe('MZ')
    expect(binary.subarray(peHeaderOffset, peHeaderOffset + 4).toString('latin1')).toBe('PE\0\0')
    expect(binary.readUInt16LE(peHeaderOffset + 4)).toBe(0xaa64)
    expect(createHash('sha256').update(new Uint8Array(binary)).digest('hex')).toBe(packageJson.sha256)
  })
})
