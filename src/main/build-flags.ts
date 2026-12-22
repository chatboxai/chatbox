/** True in development and in production builds started with DEBUG_PROD=true. */
export function isDebugBuild(): boolean {
  return process.env.NODE_ENV === 'development' || process.env.DEBUG_PROD === 'true'
}
