import { describe, expect, it } from 'vitest'
import type { AppRouter } from './router'
import { bindRouter, getRouteSessionId } from './navigation'

function routerAt(pathname: string): AppRouter {
  return { state: { location: { pathname } } } as unknown as AppRouter
}

describe('getRouteSessionId', () => {
  it('reads the session from a session route', () => {
    bindRouter(routerAt('/session/abc%20123'))
    expect(getRouteSessionId()).toBe('abc 123')
  })

  it('returns null outside session routes', () => {
    bindRouter(routerAt('/'))
    expect(getRouteSessionId()).toBeNull()
    bindRouter(routerAt('/settings/provider'))
    expect(getRouteSessionId()).toBeNull()
  })
})
