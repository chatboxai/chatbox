import type { BackupHostOptions } from '../../backup-host'
import type { BackupCodec, BackupManifest } from '../../backup-v3'

export type DetectedChatExport =
  | {
      kind: 'chatbox-backup'
      formatVersion: 1 | 2 | 3
      selection: BackupManifest['selection']
    }
  | {
      kind: 'deepseek-archive'
      conversationCount: number
    }
  | {
      kind: 'chatbox-session-jsonl'
      sessionId: string
      sessionName: string
    }
  | {
      kind: 'chatbox-session-json'
      sessionId: string
      sessionName: string
    }
  | {
      kind: 'chatbox-backup-metadata'
      metadataKind: 'manifest' | 'complete' | 'resources' | 'warnings'
      formatVersion?: 2 | 3
    }
  | {
      kind: 'chatbox-html'
      variant: 'interactive' | 'static'
      sessionName: string
    }

export interface DetectChatExportOptions {
  fileName?: string
  signal?: AbortSignal
  codec?: BackupCodec
}

export interface SingleSessionImportHost {
  jobId: string
  rows: Pick<BackupHostOptions['rows'], 'initialize' | 'stageImportRows' | 'getRevision'>
  metadata: Pick<BackupHostOptions['metadata'], 'initialize' | 'getById' | 'createMany'>
  resources: BackupHostOptions['resources']
  getSettings?: BackupHostOptions['getSettings']
}

export interface SingleSessionImportResult {
  sessionId: string
  sessionName: string
  importedMessages: number
  importedImages: number
  missingResources: number
  lossy: boolean
  idRemapped: boolean
}

export interface HtmlNodeLike {
  readonly nodeType: number
  readonly nodeName: string
  readonly textContent: string | null
  readonly childNodes: ArrayLike<HtmlNodeLike>
}

export interface HtmlElementLike extends HtmlNodeLike {
  readonly tagName: string
  readonly className?: string
  getAttribute(name: string): string | null
  querySelector(selector: string): HtmlElementLike | null
  querySelectorAll(selector: string): ArrayLike<HtmlElementLike>
}

export interface HtmlDocumentLike {
  readonly title?: string
  readonly body: HtmlElementLike | null
  getElementById(id: string): HtmlElementLike | null
  querySelector(selector: string): HtmlElementLike | null
  querySelectorAll(selector: string): ArrayLike<HtmlElementLike>
}

export type HtmlDocumentParser = (html: string) => HtmlDocumentLike
