// One place that decides light or dark, so the loading screen, the page background and the app always agree.
// Customer app: the saved choice, otherwise the device setting. Admin console: the saved choice, otherwise dark.
const KEYS = { app: 'zerobyte.theme', admin: 'zerobyte.admin-theme' } as const

export function initialDark(area: keyof typeof KEYS): boolean {
  try {
    const saved = window.localStorage.getItem(KEYS[area])
    if (saved) return saved === 'dark'
    return area === 'admin' ? true : Boolean(window.matchMedia?.('(prefers-color-scheme: dark)').matches)
  } catch {
    return area === 'admin'
  }
}

let fadeTimer: number | undefined

/**
 * Turns on a short colour cross-fade for the whole page. Call it BEFORE the theme flips (the toggle's click handler),
 * so every surface eases from light to dark (or back) instead of snapping. People who prefer reduced motion get the
 * plain, instant switch.
 */
export function beginThemeFade() {
  if (typeof document === 'undefined' || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
  const root = document.documentElement
  root.classList.add('theme-fading')
  window.clearTimeout(fadeTimer)
  fadeTimer = window.setTimeout(() => root.classList.remove('theme-fading'), 700)
}

/** Marks the whole page (loading screens, page background, browser bar) with the theme in use. */
export function applyTheme(dark: boolean) {
  document.documentElement.dataset.theme = dark ? 'dark' : 'light'
  document.querySelectorAll('meta[name="theme-color"]').forEach((meta) => {
    meta.setAttribute('content', dark ? '#0a0a0a' : '#f5f6f5')
    meta.removeAttribute('media')
  })
}

export function saveTheme(area: keyof typeof KEYS, dark: boolean) {
  beginThemeFade()
  try {
    window.localStorage.setItem(KEYS[area], dark ? 'dark' : 'light')
  } catch {
    /* storage unavailable */
  }
  applyTheme(dark)
}
