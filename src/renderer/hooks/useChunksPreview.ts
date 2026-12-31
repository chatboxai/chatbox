import type { KnowledgeBaseFile } from '@shared/types'
import { useState } from 'react'

export const useChunksPreview = () => {
  const [isOpen, setIsOpen] = useState(false)
  const [selectedFile, setSelectedFile] = useState<KnowledgeBaseFile | null>(null)
  const [initialChunkIndex, setInitialChunkIndex] = useState<number | undefined>(undefined)

  const openPreview = (file: KnowledgeBaseFile, chunkIndex?: number) => {
    setSelectedFile(file)
    setInitialChunkIndex(chunkIndex)
    setIsOpen(true)
  }

  const closePreview = () => {
    setIsOpen(false)
    setSelectedFile(null)
    setInitialChunkIndex(undefined)
  }

  return {
    isOpen,
    selectedFile,
    initialChunkIndex,
    openPreview,
    closePreview,
  }
}
