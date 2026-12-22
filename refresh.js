/**
 * Timed refreshes that are kind to the server.
 *
 *  - Every wait is the interval plus or minus 20% at random, so thousands of browsers that opened at the same moment
 *    (kickoff, a draft starting) drift apart instead of all asking at the same second.
 *  - Nothing runs while the tab is in the background. When the person comes back, it refreshes after a short random pause.
 *
 * Usage:  const stop = every(load, 30000)   ...   stop()
 */
export const jitter = (ms, spread = 0.2) => Math.round(ms * (1 - spread + Math.random() * 2 * spread))

export function every(fn, ms, { spread = 0.2, runNow = false } = {}) {
  let timer = null
  let stopped = false

  const fire = async () => {
    if (stopped) return
    try { await fn() } catch { /* the caller shows its own errors */ }
    arm()
  }
  const arm = () => {
    clearTimeout(timer)
    if (stopped || document.hidden) return
    timer = setTimeout(fire, jitter(ms, spread))
  }
  const onVisibility = () => {
    clearTimeout(timer)
    if (stopped || document.hidden) return
    timer = setTimeout(fire, Math.random() * 2000)   // back on screen: refresh soon, but not all at the same instant
  }

  document.addEventListener('visibilitychange', onVisibility)
  if (runNow) fn()
  arm()
  return () => { stopped = true; clearTimeout(timer); document.removeEventListener('visibilitychange', onVisibility) }
}
