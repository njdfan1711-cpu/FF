import { createContext, useContext, useEffect, useState } from 'react'

/** The look of the site. "classic" = rounded cards in a narrow column; "wide" = full-width sections like a regular website. */
export const THEMES = [
  { id: 'classic', label: 'Classic', hint: 'Rounded cards' },
  { id: 'wide', label: 'Full width', hint: 'Edge-to-edge sections' },
]
const KEY = 'ff_theme'

export function readTheme() {
  try {
    const v = localStorage.getItem(KEY)
    return THEMES.some((t) => t.id === v) ? v : 'classic'
  } catch { return 'classic' }
}

/** Called before the first paint so the page never flashes the wrong theme. */
export function applySavedTheme() {
  document.documentElement.dataset.theme = readTheme()
}

const ThemeContext = createContext({ theme: 'classic', setTheme: () => {} })
export const useTheme = () => useContext(ThemeContext)

export function ThemeProvider({ children }) {
  const [theme, setThemeState] = useState(readTheme)
  useEffect(() => { document.documentElement.dataset.theme = theme }, [theme])
  const setTheme = (t) => {
    setThemeState(t)
    try { localStorage.setItem(KEY, t) } catch { /* private mode: the choice just won't be remembered */ }
  }
  return <ThemeContext.Provider value={{ theme, setTheme }}>{children}</ThemeContext.Provider>
}

/** The theme picker, shown at the very bottom of every page. */
export function ThemeFooter() {
  const { theme, setTheme } = useTheme()
  return (
    <footer className="ff-footer">
      <div className="mx-auto flex flex-wrap items-center justify-center gap-x-4 gap-y-2 text-sm">
        <span id="theme-label" className="font-medium">Theme</span>
        <div role="radiogroup" aria-labelledby="theme-label" className="inline-flex overflow-hidden rounded-full border border-line bg-paper text-ink">
          {THEMES.map((t) => (
            <button
              key={t.id} type="button" role="radio" aria-checked={theme === t.id} onClick={() => setTheme(t.id)}
              title={t.hint}
              className={`px-4 py-1.5 text-sm font-medium transition-colors ${theme === t.id ? 'bg-brand text-white' : 'hover:bg-brand-soft'}`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>
    </footer>
  )
}
