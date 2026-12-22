import { type DetectedChatExport, detectChatExportFile } from '@chatbox/core/importers/chat-attachment'

const CANDIDATE_EXTENSIONS = ['.zip', '.json', '.jsonl', '.html', '.htm', '.xhtml']
const CANDIDATE_MIME_TYPES = new Set([
  'application/zip',
  'application/x-zip-compressed',
  'application/json',
  'application/x-ndjson',
  'application/jsonl',
  'text/html',
])

export interface DetectedChatExportItem {
  file: File
  detected: DetectedChatExport
  canAttachNormally: boolean
}

export type ChatExportPromptBatch =
  | {
      kind: 'chatbox-backup'
      item: DetectedChatExportItem & { detected: Extract<DetectedChatExport, { kind: 'chatbox-backup' }> }
    }
  | {
      kind: 'deepseek-archive'
      item: DetectedChatExportItem & { detected: Extract<DetectedChatExport, { kind: 'deepseek-archive' }> }
    }
  | {
      kind: 'chatbox-backup-metadata'
      item: DetectedChatExportItem & { detected: Extract<DetectedChatExport, { kind: 'chatbox-backup-metadata' }> }
    }
  | {
      kind: 'chatbox-session'
      items: Array<
        DetectedChatExportItem & {
          detected: Extract<DetectedChatExport, { kind: 'chatbox-session-jsonl' | 'chatbox-session-json' }>
        }
      >
    }
  | {
      kind: 'chatbox-html'
      items: Array<DetectedChatExportItem & { detected: Extract<DetectedChatExport, { kind: 'chatbox-html' }> }>
    }

export function isChatExportCandidateFile(file: File): boolean {
  if (file.size <= 0) return false
  if (file.type.startsWith('image/')) return false
  const lower = file.name.toLowerCase()
  if (CANDIDATE_EXTENSIONS.some((ext) => lower.endsWith(ext))) return true
  const baseMime = file.type.split(';', 1)[0].trim().toLowerCase()
  return CANDIDATE_MIME_TYPES.has(baseMime)
}

export function groupDetectedChatExports(items: DetectedChatExportItem[]): ChatExportPromptBatch[] {
  const batches: ChatExportPromptBatch[] = []
  const sessionItems: Array<
    DetectedChatExportItem & {
      detected: Extract<DetectedChatExport, { kind: 'chatbox-session-jsonl' | 'chatbox-session-json' }>
    }
  > = []
  const htmlItems: Array<DetectedChatExportItem & { detected: Extract<DetectedChatExport, { kind: 'chatbox-html' }> }> =
    []

  for (const item of items) {
    switch (item.detected.kind) {
      case 'chatbox-backup':
        batches.push({
          kind: 'chatbox-backup',
          item: item as DetectedChatExportItem & { detected: Extract<DetectedChatExport, { kind: 'chatbox-backup' }> },
        })
        break
      case 'deepseek-archive':
        batches.push({
          kind: 'deepseek-archive',
          item: item as DetectedChatExportItem & {
            detected: Extract<DetectedChatExport, { kind: 'deepseek-archive' }>
          },
        })
        break
      case 'chatbox-backup-metadata':
        batches.push({
          kind: 'chatbox-backup-metadata',
          item: item as DetectedChatExportItem & {
            detected: Extract<DetectedChatExport, { kind: 'chatbox-backup-metadata' }>
          },
        })
        break
      case 'chatbox-session-jsonl':
      case 'chatbox-session-json':
        sessionItems.push(
          item as DetectedChatExportItem & {
            detected: Extract<DetectedChatExport, { kind: 'chatbox-session-jsonl' | 'chatbox-session-json' }>
          }
        )
        break
      case 'chatbox-html':
        htmlItems.push(
          item as DetectedChatExportItem & { detected: Extract<DetectedChatExport, { kind: 'chatbox-html' }> }
        )
        break
    }
  }

  if (sessionItems.length > 0) {
    batches.push({ kind: 'chatbox-session', items: sessionItems })
  }
  if (htmlItems.length > 0) {
    batches.push({ kind: 'chatbox-html', items: htmlItems })
  }

  return batches
}

export async function partitionChatExportFiles(
  entries: Array<{ file: File; canAttachNormally: boolean }>,
  options?: { signal?: AbortSignal }
): Promise<{
  normalFiles: File[]
  rejectedFiles: File[]
  batches: ChatExportPromptBatch[]
}> {
  const normalFiles: File[] = []
  const rejectedFiles: File[] = []
  const detectedItems: DetectedChatExportItem[] = []

  for (const entry of entries) {
    if (!isChatExportCandidateFile(entry.file)) {
      if (entry.canAttachNormally) normalFiles.push(entry.file)
      else rejectedFiles.push(entry.file)
      continue
    }
    const detected = await detectChatExportFile(entry.file, {
      fileName: entry.file.name,
      signal: options?.signal,
    })
    if (detected) {
      detectedItems.push({
        file: entry.file,
        detected,
        canAttachNormally: entry.canAttachNormally,
      })
    } else if (entry.canAttachNormally) {
      normalFiles.push(entry.file)
    } else {
      rejectedFiles.push(entry.file)
    }
  }

  return {
    normalFiles,
    rejectedFiles,
    batches: groupDetectedChatExports(detectedItems),
  }
}
