import {
  type ResolveSessionPromptContextSnapshotOptions,
  resolveSessionPromptContextSnapshot as resolveSnapshot,
} from '@chatbox/core/application/memory'
import {
  captureSessionPromptContextSnapshot,
  listMemoriesForScope,
  sessionPromptContextSnapshotMatchesDirectories,
} from '@/stores/agentPersonaStore'

export function resolveSessionPromptContextSnapshot(options: ResolveSessionPromptContextSnapshotOptions) {
  return resolveSnapshot(options, {
    listMemoriesForScope,
    capture: captureSessionPromptContextSnapshot,
    matchesDirectories: sessionPromptContextSnapshotMatchesDirectories,
  })
}
