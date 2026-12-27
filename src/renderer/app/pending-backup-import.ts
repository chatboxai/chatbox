import { useEffect, useRef } from 'react'

export type PendingBackupImportKind = 'chatbox-backup' | 'deepseek-archive'

export interface PendingBackupImport {
  kind: PendingBackupImportKind
  file: File
}

let pendingImport: PendingBackupImport | null = null
const listeners = new Set<() => void>()

function notify() {
  for (const listener of listeners) listener()
}

export function setPendingBackupImport(value: PendingBackupImport | null): void {
  pendingImport = value
  notify()
}

export function consumePendingBackupImport(kind: PendingBackupImportKind): File | null {
  if (!pendingImport || pendingImport.kind !== kind) return null
  const file = pendingImport.file
  pendingImport = null
  notify()
  return file
}

export function subscribePendingBackupImport(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function usePendingBackupImport(kind: PendingBackupImportKind, onConsume: (file: File) => void): void {
  const callbackRef = useRef(onConsume)
  callbackRef.current = onConsume

  useEffect(() => {
    const consume = () => {
      const file = consumePendingBackupImport(kind)
      if (file) callbackRef.current(file)
    }
    consume()
    return subscribePendingBackupImport(consume)
  }, [kind])
}
