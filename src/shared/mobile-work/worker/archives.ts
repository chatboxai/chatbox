import { Gunzip, unzipSync, zipSync } from 'fflate'
import { workspaceSegment } from '../workspace-path'
import { MAX_FILES, MAX_TOTAL_BYTES, type WorkerFiles, workspacePath } from './files'

type ArchiveEntry = [name: string, bytes: Uint8Array]

const TAR_BLOCK = 512

function isZip(bytes: Uint8Array): boolean {
  return bytes[0] === 0x50 && bytes[1] === 0x4b && (bytes[2] === 0x03 || bytes[2] === 0x05)
}

function isGzip(bytes: Uint8Array): boolean {
  return bytes[0] === 0x1f && bytes[1] === 0x8b
}

function isUstar(bytes: Uint8Array): boolean {
  return bytes.length >= TAR_BLOCK && new TextDecoder().decode(bytes.subarray(257, 262)) === 'ustar'
}

function readZip(bytes: Uint8Array): ArchiveEntry[] {
  let total = 0
  const entries = unzipSync(bytes, {
    filter: (entry) => {
      total += Math.max(entry.size, entry.originalSize)
      if (total > MAX_TOTAL_BYTES) throw new Error('Archive exceeds 20 MiB when extracted')
      return !entry.name.endsWith('/') && !entry.name.startsWith('__MACOSX/')
    },
  })
  return Object.entries(entries)
}

/** Streams in small chunks so a gzip bomb fails at the budget instead of allocating its full output. */
function gunzip(bytes: Uint8Array): Uint8Array {
  const chunks: Uint8Array[] = []
  let total = 0
  const stream = new Gunzip((chunk) => {
    total += chunk.length
    if (total > MAX_TOTAL_BYTES) throw new Error('Archive exceeds 20 MiB when extracted')
    chunks.push(chunk)
  })
  for (let offset = 0; offset < bytes.length; offset += 16 * 1024) {
    stream.push(bytes.subarray(offset, offset + 16 * 1024), offset + 16 * 1024 >= bytes.length)
  }
  const output = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    output.set(chunk, offset)
    offset += chunk.length
  }
  return output
}

function tarString(bytes: Uint8Array): string {
  const end = bytes.indexOf(0)
  return new TextDecoder().decode(end === -1 ? bytes : bytes.subarray(0, end))
}

function tarNumber(bytes: Uint8Array): number {
  const text = tarString(bytes).trim()
  if (!/^[0-7]*$/.test(text)) throw new Error('Invalid tar archive')
  return text ? Number.parseInt(text, 8) : 0
}

function paxPath(bytes: Uint8Array): string | undefined {
  let path: string | undefined
  for (let offset = 0; offset < bytes.length; ) {
    const space = bytes.indexOf(0x20, offset)
    const length = Number.parseInt(new TextDecoder().decode(bytes.subarray(offset, space)), 10)
    if (space === -1 || !(length > 0)) throw new Error('Invalid tar archive')
    const record = new TextDecoder().decode(bytes.subarray(space + 1, offset + length - 1))
    if (record.startsWith('path=')) path = record.slice(5)
    offset += length
  }
  return path
}

/** Reads regular files from ustar, GNU and pax archives; links, devices and directories are skipped. */
export function readTar(bytes: Uint8Array): ArchiveEntry[] {
  const entries: ArchiveEntry[] = []
  let total = 0
  let longName: string | undefined
  let paxName: string | undefined
  for (let offset = 0; offset + TAR_BLOCK <= bytes.length; ) {
    const header = bytes.subarray(offset, offset + TAR_BLOCK)
    if (header.every((byte) => byte === 0)) break
    let checksum = 8 * 0x20
    for (let index = 0; index < TAR_BLOCK; index++) if (index < 148 || index >= 156) checksum += header[index]
    if (checksum !== tarNumber(header.subarray(148, 156))) throw new Error('Invalid tar archive')
    const size = tarNumber(header.subarray(124, 136))
    const start = offset + TAR_BLOCK
    if (start + size > bytes.length) throw new Error('Truncated tar archive')
    const data = bytes.subarray(start, start + size)
    offset = start + Math.ceil(size / TAR_BLOCK) * TAR_BLOCK
    const type = String.fromCharCode(header[156])
    if (type === 'L') {
      longName = tarString(data)
      continue
    }
    if (type === 'x') {
      paxName = paxPath(data) ?? paxName
      continue
    }
    if (type === 'g' || type === 'K') continue
    const prefix = isUstar(header) ? tarString(header.subarray(345, 500)) : ''
    const name = paxName ?? longName ?? (prefix ? `${prefix}/` : '') + tarString(header.subarray(0, 100))
    longName = paxName = undefined
    if ((type !== '0' && type !== '\0' && type !== '7') || name.endsWith('/')) continue
    total += size
    if (total > MAX_TOTAL_BYTES) throw new Error('Archive exceeds 20 MiB when extracted')
    entries.push([name, data])
  }
  return entries
}

function readArchive(name: string, bytes: Uint8Array): ArchiveEntry[] {
  if (isZip(bytes)) return readZip(bytes)
  const lower = name.toLowerCase()
  if (isGzip(bytes)) {
    const inner = gunzip(bytes)
    if (/\.(tgz|tar\.gz)$/.test(lower) || isUstar(inner)) return readTar(inner)
    const base = name.split('/').pop() ?? name
    return [[base.replace(/\.gz$/i, '') || 'file', inner]]
  }
  if (lower.endsWith('.tar') || isUstar(bytes)) return readTar(bytes)
  throw new Error('Unsupported archive format; use .zip, .tar, .tar.gz, .tgz or .gz')
}

/** Directory arguments accept one trailing slash. */
function directoryPath(value: unknown): string {
  return workspacePath(typeof value === 'string' ? value.replace(/\/$/, '') : value)
}

function assertParentsAreDirectories(existing: Set<string>, path: string): void {
  for (let end = path.indexOf('/'); end !== -1; end = path.indexOf('/', end + 1)) {
    if (existing.has(path.slice(0, end))) throw new Error(`Cannot write ${path}: ${path.slice(0, end)} is a file`)
  }
}

/** Resolves every destination before writing so a rejected archive leaves the workspace unchanged. */
function writeArchiveEntries(workspace: WorkerFiles, directory: unknown, entries: ArchiveEntry[]): string[] {
  const target = directoryPath(directory)
  const existing = new Set(workspace.list())
  const destinations = new Map<string, Uint8Array>()
  for (const [name, bytes] of entries) {
    const segments = name
      .replace(/\\/g, '/')
      .split('/')
      .filter((segment) => segment && segment !== '.')
    if (segments.length === 0 || segments[0] === '__MACOSX') continue
    if (segments.includes('..')) throw new Error(`Archive entry must stay inside the workspace: ${name}`)
    const path = `${target}/${segments.map(workspaceSegment).join('/')}`
    if (destinations.has(path)) throw new Error(`Archive entries collide at ${path}`)
    assertParentsAreDirectories(existing, path)
    destinations.set(path, bytes)
  }
  const added = [...destinations.keys()].filter((path) => !existing.has(path)).length
  if (existing.size + added > MAX_FILES) {
    throw new Error(
      `Archive has ${destinations.size} files but the workspace holds at most ${MAX_FILES} files (${existing.size} in use); extract fewer files or remove some first`
    )
  }
  for (const [path, bytes] of destinations) workspace.write(path, bytes)
  return [...destinations.keys()]
}

export function extractArchive(workspace: WorkerFiles, path: unknown, directory: unknown): string[] {
  const source = workspacePath(path)
  return writeArchiveEntries(workspace, directory, readArchive(source, workspace.read(source)))
}

/** Matches a file path exactly or every file under a directory prefix. */
export function matchPaths(workspace: WorkerFiles, path: unknown): string[] {
  const normalized = directoryPath(path)
  const matches = workspace.list().filter((file) => file === normalized || file.startsWith(`${normalized}/`))
  if (matches.length === 0) throw new Error(`File not found: ${normalized}`)
  return matches
}

export function createZip(workspace: WorkerFiles, paths: unknown, zipPath: unknown): { path: string; bytes: number } {
  const target = workspacePath(zipPath)
  workspace.assertWritable(target)
  assertParentsAreDirectories(new Set(workspace.list()), target)
  const sources = typeof paths === 'string' ? [paths] : paths
  if (!Array.isArray(sources) || sources.length === 0) throw new Error('Provide the files or directories to zip')
  const entries: Record<string, Uint8Array> = {}
  for (const source of sources) {
    for (const file of matchPaths(workspace, source)) if (file !== target) entries[file] = workspace.read(file)
  }
  const bytes = zipSync(entries)
  workspace.write(target, bytes)
  return { path: target, bytes: bytes.length }
}

export function removePaths(workspace: WorkerFiles, path: unknown): string[] {
  workspace.assertWritable(directoryPath(path))
  const matches = matchPaths(workspace, path)
  for (const file of matches) workspace.delete(file)
  return matches
}

export function movePaths(workspace: WorkerFiles, from: unknown, to: unknown): string[] {
  const source = directoryPath(from)
  const destination = directoryPath(to)
  if (destination === source || destination.startsWith(`${source}/`)) throw new Error('Cannot move a path into itself')
  workspace.assertWritable(source)
  workspace.assertWritable(destination)
  const matches = matchPaths(workspace, source)
  const existing = new Set(workspace.list())
  if ([...existing].some((file) => file === destination || file.startsWith(`${destination}/`)))
    throw new Error(`Destination already exists: ${destination}`)
  assertParentsAreDirectories(existing, destination)
  const moves = matches.map((file) => [file, destination + file.slice(source.length)] as const)
  for (const [file, next] of moves) {
    const bytes = workspace.read(file)
    workspace.delete(file)
    workspace.write(next, bytes)
  }
  return moves.map(([, next]) => next)
}
