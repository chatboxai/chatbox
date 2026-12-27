import { useRouterState } from '@tanstack/react-router'
import type { AppRouter } from './router'

let boundRouter: AppRouter | undefined

/** Called once by `router.tsx` when the application router is created. */
export function bindRouter(router: AppRouter): void {
  boundRouter = router
}

/**
 * Imperative access to the application router for code outside React render
 * (stores, shortcuts, event handlers). Importing this module instead of
 * `router.tsx` keeps callers independent of the generated route tree.
 */
export function getRouter(): AppRouter {
  if (!boundRouter) throw new Error('The application router has not been created yet.')
  return boundRouter
}

type RouterNavigateOptions = Parameters<AppRouter['navigate']>[0]

/**
 * Navigates to a path assembled at runtime (session ids, mobile deep links, the
 * settings modal path). TanStack types `to` as the union of known route paths,
 * which a runtime-built string can never satisfy statically; the router still
 * resolves and validates the path at runtime.
 */
export function navigateToDynamicPath(options: {
  to: string
  replace?: boolean
  search?: Record<string, unknown>
  mask?: { to: string }
}): void {
  void getRouter().navigate(options as RouterNavigateOptions)
}

/**
 * Reads the root-level `settings` search param that drives the settings modal.
 * No route declares it, so the value is read structurally rather than through
 * the router's typed search.
 */
export function getSettingsSearchParam(search: unknown): string | undefined {
  const value = (search as Record<string, unknown> | null | undefined)?.settings
  return typeof value === 'string' ? value : undefined
}

function sessionIdFromPathname(pathname: string): string | null {
  const match = pathname.match(/^\/session\/([^/]+)/)
  return match?.[1] ? decodeURIComponent(match[1]) : null
}

/** The session shown by the current route, or null outside a session page. */
export function getRouteSessionId(): string | null {
  return boundRouter ? sessionIdFromPathname(boundRouter.state.location.pathname) : null
}

/** Reactive variant of `getRouteSessionId` for components rendered inside the router. */
export function useRouteSessionId(): string | null {
  return useRouterState({ select: (state) => sessionIdFromPathname(state.location.pathname) })
}
