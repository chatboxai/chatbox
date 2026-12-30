import NiceModal from '@ebay/nice-modal-react'
import { t } from 'i18next'
import { dateTime, ScheduleLabel } from '@/components/scheduled-tasks/TaskEditor'
import type { ConfirmModalProps } from '@/modals/ConfirmModal'
import type { Task } from './schedule'

let pending = false
async function confirmTask(props: ConfirmModalProps) {
  if (pending || props.signal?.aborted) return false
  pending = true
  try {
    const answer = await NiceModal.show<boolean>('scheduled-task-confirm', { ...props })
    return answer === true && !props.signal?.aborted
  } finally {
    pending = false
  }
}

function TaskSummary({ task }: { task: Task }) {
  return (
    <>
      <strong>{task.name}</strong>
      <br />
      {task.schedule.kind === 'once' ? dateTime(task.schedule.at) : <ScheduleLabel task={task} />}
    </>
  )
}

export function confirmTaskDeletion(task: Task, signal?: AbortSignal) {
  return confirmTask({
    signal,
    title: String(t('Delete task?')),
    message: (
      <>
        <TaskSummary task={task} />
        <br />
        {t('Run history will be removed. Existing chats will be kept.')}
      </>
    ),
    confirmText: String(t('Delete')),
    danger: true,
  })
}

function WorkTaskMessage({ task, prompt }: { task: Task; prompt: string }) {
  return (
    <>
      <TaskSummary task={task} />
      <br />
      {t('Work Mode')} · {task.approval === 'smart' ? t('Smart Approval') : t('Always Ask')}
      {task.directory && (
        <span className="block break-all">
          {t('Working Directory')} · {task.directory}
        </span>
      )}
      {task.knowledgeBases.length > 0 && (
        <span className="block">
          {t('Knowledge Base')} · {task.knowledgeBases.map((base) => base.name).join(', ')}
        </span>
      )}
      <span className="block my-3">
        {t(
          'Work mode can use enabled tools and skills. Files in the selected directory can be read and changed without asking.'
        )}
      </span>
      <strong>{t('Prompt')}</strong>
      <bdi className="block mt-1 max-h-56 overflow-auto break-words rounded-lg bg-chatbox-background-secondary p-3">
        {prompt}
      </bdi>
    </>
  )
}

export function confirmWorkTask(task: Task, signal?: AbortSignal) {
  return confirmTask({
    signal,
    title: String(t('New Task')),
    message: <WorkTaskMessage task={task} prompt={task.prompt} />,
    confirmText: String(t('Create')),
  })
}

export function confirmWorkPrompt(task: Task, prompt: string, signal?: AbortSignal) {
  return confirmTask({
    signal,
    title: String(t('Edit task')),
    message: <WorkTaskMessage task={task} prompt={prompt} />,
    confirmText: String(t('Save')),
  })
}
