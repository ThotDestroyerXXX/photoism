import gsap from 'gsap'

declare global {
  interface Window {
    /** Set by the inline script in index.html in case this module never runs. */
    loadFailsafe?: number
  }
}

/** Longest wait for slow files before the page is shown anyway. */
const MAX_WAIT = 8000
/** Shortest time on screen, counted from navigation, so it does not just blink. */
const MIN_SHOWN = 700

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, Math.max(0, ms)))

/**
 * Holds the loading screen until every task has settled, then calls `onReveal`
 * as the page comes into view. A failed task counts as settled.
 */
export async function runLoader(tasks: Promise<unknown>[], onReveal: () => void) {
  const root = document.documentElement
  clearTimeout(window.loadFailsafe)

  const loader = document.querySelector<HTMLElement>('.loader')
  // The failsafe already showed the page, so do not cover it again.
  if (!loader || !root.classList.contains('loading')) return onReveal()

  const value = loader.querySelector<HTMLElement>('.loader__value')!
  const behind = [...document.body.children].filter(
    (element): element is HTMLElement => element instanceof HTMLElement && element !== loader,
  )
  behind.forEach((element) => (element.inert = true))

  let done = 0
  function progress() {
    const share = done / tasks.length
    const percent = Math.round(share * 100)
    loader!.style.setProperty('--progress', String(share))
    loader!.setAttribute('aria-valuenow', String(percent))
    value.textContent = `${percent}%`
  }

  const settled = tasks.map((task) =>
    task
      .catch(() => {})
      .then(() => {
        done++
        progress()
      }),
  )
  await Promise.race([Promise.all(settled), wait(MAX_WAIT)])

  function reveal() {
    behind.forEach((element) => (element.inert = false))
    onReveal()
  }

  if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
    root.classList.remove('loading')
    return reveal()
  }

  await wait(MIN_SHOWN - performance.now())
  // Focus confirmed: the corners turn cobalt, then the screen lifts.
  loader.classList.add('is-locked')
  await wait(280)
  reveal()
  loader.style.pointerEvents = 'none'
  gsap.to(loader.querySelector('.loader__frame'), { scale: 1.7, duration: 0.5, ease: 'power3.in' })
  gsap.to(loader, {
    opacity: 0,
    duration: 0.4,
    delay: 0.15,
    ease: 'power2.inOut',
    onComplete: () => root.classList.remove('loading'),
  })
}
