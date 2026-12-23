// A shared link looks like https://your-site/?survivor=CODE. Keep the code through sign-up, then offer to join.
const KEY = 'ff_survivor_invite'
export function captureInvite() {
  try {
    const url = new URL(window.location.href)
    const code = url.searchParams.get('survivor')
    const play = url.searchParams.get('play') // links from the marketing site
    if (!code && !play) return
    if (code) localStorage.setItem(KEY, code)
    if (play === 'survivor' || play === 'mock') localStorage.setItem('ff_view', play)
    url.searchParams.delete('survivor')
    url.searchParams.delete('play')
    window.history.replaceState(null, '', url.pathname + url.search)
  } catch { /* private mode: they can type the code */ }
}
export const savedInvite = () => { try { return localStorage.getItem(KEY) || '' } catch { return '' } }
export const clearInvite = () => { try { localStorage.removeItem(KEY) } catch { /* fine */ } }
