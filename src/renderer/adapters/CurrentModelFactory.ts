import { ModelFactory } from '@chatbox/core/application/model'
import { getModel } from '@shared/providers'
import { rendererApplication } from '@/app/renderer-application'
import platform from '@/platform'
import { createModelDependencies } from './RendererModelDependencies'

/** Current Renderer composition of the host-neutral model factory. */
export const currentModelFactory = new ModelFactory({
  settingsRepository: rendererApplication.settings,
  loadConfig: () => platform.getConfig(),
  createDependencies: () => createModelDependencies(),
  resolveModel: getModel,
})
