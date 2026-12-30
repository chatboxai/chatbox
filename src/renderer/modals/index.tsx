import NiceModal from '@ebay/nice-modal-react'
import CopilotSettingsModal from '../routes/copilots/-components/CopilotSettingsModal'
import AgentModeRewardClaimSuccess from './AgentModeRewardClaimSuccess'
import AppStoreRating from './AppStoreRating'
import ArtifactPreview from './ArtifactPreview'
import ClearSessionList from './ClearSessionList'
import ConfirmModal from './ConfirmModal'
import ContentViewer from './ContentViewer'
import DeleteMessageScope from './DeleteMessageScope'
import ExportChat from './ExportChat'
import FileParseError from './FileParseError'
import JsonViewer from './JsonViewer'
import KnowledgeBaseCitationModal from './KnowledgeBaseCitationModal'
import MessageEdit from './MessageEdit'
import MessageFeedback from './MessageFeedback'
import ModelEdit from './ModelEdit'
import ProTrialClaim from './ProTrialClaim'
import ReportContent from './ReportContent'
import SessionFolderCreate from './SessionFolderCreate'
import SessionFolderMove from './SessionFolderMove'
import SessionFolderName from './SessionFolderName'
import SessionSettings from './SessionSettings'
import ThreadNameEdit from './ThreadNameEdit'
import VibedropPublish from './VibedropPublish'
import Welcome from './Welcome'

NiceModal.register('welcome', Welcome)
NiceModal.register('agent-mode-reward-claim-success', AgentModeRewardClaimSuccess)
NiceModal.register('pro-trial-claim', ProTrialClaim)
NiceModal.register('file-parse-error', FileParseError)
NiceModal.register('content-viewer', ContentViewer)
NiceModal.register('session-settings', SessionSettings)
NiceModal.register('app-store-rating', AppStoreRating)
NiceModal.register('artifact-preview', ArtifactPreview)
NiceModal.register('clear-session-list', ClearSessionList)
NiceModal.register('session-folder-create', SessionFolderCreate)
NiceModal.register('session-folder-name', SessionFolderName)
NiceModal.register('session-folder-move', SessionFolderMove)
NiceModal.register('confirm', ConfirmModal)
NiceModal.register('scheduled-task-confirm', ConfirmModal)
NiceModal.register('delete-message-scope', DeleteMessageScope)
NiceModal.register('missing-model-confirm', ConfirmModal)
NiceModal.register('image-points-confirm', ConfirmModal)
NiceModal.register('export-chat', ExportChat)
NiceModal.register('message-edit', MessageEdit)
NiceModal.register('message-feedback', MessageFeedback)
NiceModal.register('json-viewer', JsonViewer)
NiceModal.register('kb-citation-viewer', KnowledgeBaseCitationModal)
NiceModal.register('report-content', ReportContent)
NiceModal.register('model-edit', ModelEdit)
NiceModal.register('thread-name-edit', ThreadNameEdit)
NiceModal.register('vibedrop-publish', VibedropPublish)
NiceModal.register('copilot-settings', CopilotSettingsModal)
