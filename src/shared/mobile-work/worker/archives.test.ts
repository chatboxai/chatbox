import { gzipSync, unzipSync, zipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { bytesToBase64 } from '../../utils/base64'
import { decodeBase64, type EncodedFile } from './files'
import { runRequest } from './runtime'

interface TarEntry {
  name: string
  data?: string | Uint8Array
  type?: string
  prefix?: string
  linkName?: string
}

const encoder = new TextEncoder()

function tarHeader(entry: TarEntry, size: number): Uint8Array {
  const header = new Uint8Array(512)
  const put = (offset: number, length: number, value: string) =>
    header.set(encoder.encode(value).subarray(0, length), offset)
  put(0, 100, entry.name)
  put(100, 8, '0000644\0')
  put(108, 8, '0000000\0')
  put(116, 8, '0000000\0')
  put(124, 12, `${size.toString(8).padStart(11, '0')}\0`)
  put(136, 12, '00000000000\0')
  header.fill(0x20, 148, 156)
  header[156] = (entry.type ?? '0').charCodeAt(0)
  put(157, 100, entry.linkName ?? '')
  put(257, 6, 'ustar\0')
  put(263, 2, '00')
  put(345, 155, entry.prefix ?? '')
  const checksum = header.reduce((sum, byte) => sum + byte, 0)
  put(148, 8, `${checksum.toString(8).padStart(6, '0')}\0 `)
  return header
}

function tar(entries: TarEntry[]): Uint8Array {
  const blocks: Uint8Array[] = []
  for (const entry of entries) {
    const data = typeof entry.data === 'string' ? encoder.encode(entry.data) : (entry.data ?? new Uint8Array())
    blocks.push(tarHeader(entry, data.length), data, new Uint8Array((512 - (data.length % 512)) % 512))
  }
  blocks.push(new Uint8Array(1024))
  const output = new Uint8Array(blocks.reduce((sum, block) => sum + block.length, 0))
  let offset = 0
  for (const block of blocks) {
    output.set(block, offset)
    offset += block.length
  }
  return output
}

function pax(records: Record<string, string>): Uint8Array {
  let text = ''
  for (const [key, value] of Object.entries(records)) {
    const body = ` ${key}=${value}\n`
    const bytes = encoder.encode(body).length
    let length = bytes
    while (String(length).length + bytes !== length) length = String(length).length + bytes
    text += `${length}${body}`
  }
  return encoder.encode(text)
}

function run(code: string, files: Record<string, Uint8Array | string> = {}) {
  const encoded: Record<string, EncodedFile> = {}
  for (const [path, value] of Object.entries(files))
    encoded[path] = { base64: bytesToBase64(typeof value === 'string' ? encoder.encode(value) : value) }
  return runRequest({ id: 'archives', files: encoded, code }).then(({ result }) => result)
}

function text(files: Record<string, EncodedFile>, path: string): string {
  return new TextDecoder().decode(decodeBase64(files[path].base64))
}

const extract = (archive: string, directory = 'output') =>
  `console.log(JSON.stringify(await files.extract(${JSON.stringify(archive)}, ${JSON.stringify(directory)})))`

describe('files.extract', () => {
  const sample = tar([
    { name: 'site/', type: '5' },
    { name: 'site/index.html', data: '<h1>hi</h1>' },
    { name: 'notes.txt', data: 'notes' },
  ])

  it.each([
    ['input/site.tar', sample],
    ['input/site.tar.gz', gzipSync(sample)],
    ['input/site.tgz', gzipSync(sample)],
    ['input/site.bin', gzipSync(sample)],
  ])('extracts %s', async (path, archive) => {
    const result = await run(extract(path), { [path]: archive })
    expect(result.error).toBeUndefined()
    expect(result.stdout).toBe('["output/site/index.html","output/notes.txt"]\n')
    expect(text(result.files, 'output/site/index.html')).toBe('<h1>hi</h1>')
  })

  it('restores a single gzip file and keeps files.unzip for zip archives', async () => {
    const result = await run(`${extract('input/report.csv.gz')}; await files.unzip('input/a.zip', 'output/zip')`, {
      'input/report.csv.gz': gzipSync(encoder.encode('a,b')),
      'input/a.zip': zipSync({ 'a.txt': encoder.encode('a') }),
    })
    expect(result.error).toBeUndefined()
    expect(result.stdout).toBe('["output/report.csv"]\n')
    expect(text(result.files, 'output/report.csv')).toBe('a,b')
    expect(text(result.files, 'output/zip/a.txt')).toBe('a')
  })

  it('reads ustar prefixes, GNU long names and pax paths', async () => {
    const longName = `${'deep/'.repeat(30)}file.txt`
    const archive = tar([
      { name: 'b.txt', prefix: 'prefixed/dir', data: 'prefix' },
      { name: '././@LongLink', type: 'L', data: `${longName}\0` },
      { name: longName.slice(0, 99), data: 'gnu' },
      { name: 'PaxHeaders/x', type: 'x', data: pax({ path: 'pax/报告.txt', mtime: '1' }) },
      { name: 'ignored.txt', data: 'pax' },
    ])
    const result = await run(extract('input/a.tar'), { 'input/a.tar': archive })
    expect(result.error).toBeUndefined()
    expect(JSON.parse(result.stdout)).toEqual([
      'output/prefixed/dir/b.txt',
      `output/${longName}`,
      'output/pax/报告.txt',
    ])
    expect(text(result.files, `output/${longName}`)).toBe('gnu')
    expect(text(result.files, 'output/pax/报告.txt')).toBe('pax')
  })

  it('skips links, devices and directories without following them', async () => {
    const archive = tar([
      { name: 'link', type: '2', linkName: '/etc/passwd' },
      { name: 'hard', type: '1', linkName: 'secret.txt' },
      { name: 'device', type: '3' },
      { name: 'fifo', type: '6' },
      { name: 'dir/', type: '5' },
      { name: 'secret.txt', data: 'kept' },
    ])
    const result = await run(extract('input/a.tar'), { 'input/a.tar': archive })
    expect(result.error).toBeUndefined()
    expect(Object.keys(result.files)).toEqual(['output/secret.txt'])
  })

  it('keeps absolute entry names inside the target directory', async () => {
    const result = await run(`${extract('input/a.tar')}; ${extract('input/a.zip', 'output/zip')}`, {
      'input/a.tar': tar([{ name: '/etc/passwd', data: 'tar' }]),
      'input/a.zip': zipSync({ '/etc/hosts': encoder.encode('zip') }),
    })
    expect(result.error).toBeUndefined()
    expect(Object.keys(result.files).sort()).toEqual(['output/etc/passwd', 'output/zip/etc/hosts'])
  })

  it.each([
    [
      'tar traversal',
      'input/a.tar',
      tar([
        { name: 'ok.txt', data: 'ok' },
        { name: '../evil.txt', data: 'x' },
      ]),
    ],
    [
      'pax traversal',
      'input/a.tar',
      tar([{ name: 'h', type: 'x', data: pax({ path: 'a/../../evil' }) }, { name: 'a' }]),
    ],
    [
      'zip traversal',
      'input/a.zip',
      zipSync({ 'ok.txt': new Uint8Array([1]), 'a/../../evil.txt': new Uint8Array([1]) }),
    ],
  ])('rejects %s before writing any file', async (_, path, archive) => {
    const result = await run(extract(path), { [path]: archive })
    expect(result.error).toMatch(/inside the workspace/)
    expect(result.files).toEqual({})
  })

  it.each([
    [
      'colliding names',
      tar([
        { name: 'a:b.txt', data: '1' },
        { name: 'a%b.txt', data: '2' },
      ]),
      /collide at output\/a_b.txt/,
    ],
    [
      'too many files',
      tar(Array.from({ length: 130 }, (_, i) => ({ name: `${i}.txt`, data: 'x' }))),
      /Archive has 130 files.*at most 128/,
    ],
    ['a truncated entry', tar([{ name: 'a.txt', data: 'abc' }]).slice(0, 514), /Truncated tar/],
    [
      'a corrupt header',
      (() => {
        const bytes = tar([{ name: 'a.txt', data: 'abc' }])
        bytes[0] = 0x41
        return bytes
      })(),
      /Invalid tar/,
    ],
  ])('rejects a tar with %s', async (_, archive, error) => {
    const result = await run(extract('input/a.tar'), { 'input/a.tar': archive })
    expect(result.error).toMatch(error)
    expect(result.files).toEqual({})
  })

  it('counts existing workspace files against the file limit', async () => {
    const existing = Object.fromEntries(Array.from({ length: 127 }, (_, i) => [`output/${i}.txt`, 'x']))
    const result = await run(extract('input/a.tar', 'output/new'), {
      ...existing,
      'input/a.tar': tar([
        { name: 'a.txt', data: '1' },
        { name: 'b.txt', data: '2' },
      ]),
    })
    expect(result.error).toMatch(/Archive has 2 files.*\(128 in use\)/)
  })

  it.each([
    ['input/bomb.tgz', gzipSync(tar([{ name: 'zeros.bin', data: new Uint8Array(21 * 1024 * 1024) }]))],
    ['input/bomb.gz', gzipSync(new Uint8Array(21 * 1024 * 1024))],
  ])('stops decompressing %s at the 20 MiB budget', async (path, archive) => {
    const result = await run(extract(path), { [path]: archive })
    expect(result.error).toMatch(/exceeds 20 MiB/)
    expect(result.files).toEqual({})
  })

  it.each([
    ['input/a.rar', new Uint8Array([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x00]), /Unsupported archive format/],
    ['input/a.tgz', gzipSync(encoder.encode('x'.repeat(2048))).slice(0, 20), /./],
  ])('rejects %s', async (path, archive, error) => {
    const result = await run(extract(path), { [path]: archive })
    expect(result.error).toMatch(error)
    expect(result.files).toEqual({})
  })

  it('refuses read-only targets', async () => {
    const result = await run(extract('input/a.tar', 'input/x'), { 'input/a.tar': sample })
    expect(result.error).toMatch(/read-only/)
  })

  it('refuses entries beneath an existing file', async () => {
    const result = await run(extract('input/a.tar'), { 'input/a.tar': sample, 'output/site': 'file' })
    expect(result.error).toMatch(/output\/site is a file/)
    expect(result.files).toEqual({})
  })
})

describe('files.zip', () => {
  it('compresses files and directory prefixes with their workspace paths', async () => {
    const result = await run(
      `console.log(JSON.stringify(await files.zip(['output/site', 'input/data.csv'], 'output/site.zip')))`,
      {
        'output/site/index.html': '<h1>',
        'output/site/css/a.css': 'a{}',
        'output/other.txt': 'no',
        'input/data.csv': 'a,b',
      }
    )
    expect(result.error).toBeUndefined()
    const zip = decodeBase64(result.files['output/site.zip'].base64)
    expect(JSON.parse(result.stdout)).toEqual({ path: 'output/site.zip', bytes: zip.length })
    expect(Object.keys(unzipSync(zip)).sort()).toEqual([
      'input/data.csv',
      'output/site/css/a.css',
      'output/site/index.html',
    ])
  })

  it.each([
    ['a read-only target', `await files.zip(['output/a.txt'], 'input/a.zip')`, /read-only/],
    ['a missing source', `await files.zip(['output/missing'], 'output/a.zip')`, /File not found/],
    ['no sources', `await files.zip([], 'output/a.zip')`, /Provide the files/],
    ['a target beneath a file', `await files.zip(['output/a.txt'], 'output/a.txt/a.zip')`, /output\/a.txt is a file/],
  ])('rejects %s', async (_, code, error) => {
    const result = await run(code, { 'output/a.txt': 'a' })
    expect(result.error).toMatch(error)
    expect(result.files).toEqual({})
  })

  it('rejects output above the 10 MiB file limit', async () => {
    const random = () => {
      const bytes = new Uint8Array(6 * 1024 * 1024)
      for (let offset = 0; offset < bytes.length; offset += 65536)
        crypto.getRandomValues(bytes.subarray(offset, offset + 65536))
      return bytes
    }
    const result = await run(`await files.zip('output', 'output/all.zip')`, {
      'output/a.bin': random(),
      'output/b.bin': random(),
    })
    expect(result.error).toMatch(/10 MiB/)
  })
})

describe('files.remove and files.move', () => {
  const workspace = {
    'input/a.txt': 'in',
    'output/a.txt': 'a',
    'output/site/index.html': 'i',
    'output/site/b.css': 'b',
  }

  it('removes a file or directory prefix and reports every deletion', async () => {
    const result = await run(
      `
      await files.writeText('output/tmp.txt', 'tmp');
      console.log(JSON.stringify(await files.remove('output/site')));
      await files.remove('output/tmp.txt');
      console.log(JSON.stringify(await files.list()));
      `,
      workspace
    )
    expect(result.error).toBeUndefined()
    expect(result.stdout).toBe('["output/site/b.css","output/site/index.html"]\n["input/a.txt","output/a.txt"]\n')
    expect(result.files).toEqual({})
    expect(result.deleted?.sort()).toEqual(['output/site/b.css', 'output/site/index.html', 'output/tmp.txt'])
  })

  it('accepts a trailing slash on directory arguments', async () => {
    const result = await run(
      `
      await files.move('output/site/', 'output/web/');
      await files.zip(['output/web/'], 'output/web.zip');
      await files.extract('output/web.zip', 'output/copy/');
      await files.remove('output/web/');
      console.log(JSON.stringify(await files.list()));
      `,
      workspace
    )
    expect(result.error).toBeUndefined()
    expect(JSON.parse(result.stdout)).toEqual([
      'input/a.txt',
      'output/a.txt',
      'output/copy/output/web/b.css',
      'output/copy/output/web/index.html',
      'output/web.zip',
    ])
  })

  it('moves a directory prefix and a file without overwriting', async () => {
    const result = await run(
      `
      console.log(JSON.stringify(await files.move('output/site', 'output/web')));
      console.log(JSON.stringify(await files.move('output/a.txt', 'output/web/a.txt')));
      `,
      workspace
    )
    expect(result.error).toBeUndefined()
    expect(result.stdout).toBe('["output/web/b.css","output/web/index.html"]\n["output/web/a.txt"]\n')
    expect(Object.keys(result.files).sort()).toEqual(['output/web/a.txt', 'output/web/b.css', 'output/web/index.html'])
    expect(text(result.files, 'output/web/a.txt')).toBe('a')
    expect(result.deleted?.sort()).toEqual(['output/a.txt', 'output/site/b.css', 'output/site/index.html'])
  })

  it('keeps a rewritten path out of the deleted list', async () => {
    const result = await run(
      `await files.remove('output/a.txt'); await files.writeText('output/a.txt', 'new')`,
      workspace
    )
    expect(result.error).toBeUndefined()
    expect(text(result.files, 'output/a.txt')).toBe('new')
    expect(result.deleted).toEqual([])
  })

  it.each([
    ['removing input', `await files.remove('input/a.txt')`, /read-only/],
    ['removing the input directory', `await files.remove('input')`, /read-only/],
    ['removing artifacts', `await files.remove('artifacts')`, /read-only/],
    ['removing a missing path', `await files.remove('output/missing')`, /File not found/],
    ['moving from input', `await files.move('input/a.txt', 'output/b.txt')`, /read-only/],
    ['moving into input', `await files.move('output/a.txt', 'input/b.txt')`, /read-only/],
    ['overwriting a file', `await files.move('output/a.txt', 'output/site/b.css')`, /already exists/],
    ['overwriting a directory', `await files.move('output/a.txt', 'output/site')`, /already exists/],
    ['moving beneath a file', `await files.move('output/site/b.css', 'output/a.txt/b.css')`, /output\/a.txt is a file/],
    ['moving into itself', `await files.move('output/site', 'output/site/inner')`, /into itself/],
    ['escaping the workspace', `await files.move('output/a.txt', '../a.txt')`, /inside the workspace/],
  ])('refuses %s', async (_, code, error) => {
    const result = await run(code, workspace)
    expect(result.error).toMatch(error)
    expect(result.files).toEqual({})
    expect(result.deleted).toEqual([])
  })
})
