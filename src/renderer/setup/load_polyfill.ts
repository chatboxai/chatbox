import { CHATBOX_BUILD_TARGET } from '../variables'
import { installAbortSignalThrowIfAborted } from './abort-signal-polyfill'

// Synchronous, and a no-op where the runtime already has it: unlike the core-js
// import below, it must be in place before the first generation request.
installAbortSignalThrowIfAborted()

if (CHATBOX_BUILD_TARGET === 'mobile_app') {
  import('core-js/actual').catch((error) => {
    // Optionally log or handle the import error
    console.error('Failed to load polyfills:', error)
  })
}
