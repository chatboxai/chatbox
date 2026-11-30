import { getThemeDesign } from '@/hooks/useAppTheme'
import { getRouter, navigateToDynamicPath } from '@/navigation'

export function navigateToSettings(path?: string) {
  if (window.matchMedia(`(max-width:${getThemeDesign('light', 'en').breakpoints?.values?.sm || 640}px)`).matches) {
    navigateToDynamicPath({
      to: `/settings${path ? (path.startsWith('/') ? path : `/${path}`) : ''}`,
    })
  } else {
    navigateToDynamicPath({
      to: getRouter().state.location.pathname,
      search: {
        settings: `/settings${path ? (path.startsWith('/') ? path : `/${path}`) : ''}`,
      },
      mask: {
        to: '/settings',
      },
    })
  }
}
