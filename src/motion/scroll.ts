import gsap from 'gsap'
import { ScrollTrigger } from 'gsap/ScrollTrigger'
import Lenis from 'lenis'
import type { Lens } from '../hero/lens.ts'

/** The one smooth-scroll instance. Absent when reduced motion is preferred. */
let lenis: Lenis | undefined

/** Stops the page scrolling behind a full-screen layer. */
export function lockScroll(locked: boolean) {
  document.documentElement.classList.toggle('viewer-open', locked)
  if (locked) lenis?.stop()
  else lenis?.start()
}

/** Scrolls the page to `y`, through the smooth scroller when it is running. */
export function scrollToY(y: number, immediate: boolean) {
  if (lenis) {
    // Lenis measures the page on its own schedule; a pin added a moment ago would otherwise clamp the jump short.
    lenis.resize()
    lenis.scrollTo(y, { immediate, force: true })
  }
  else window.scrollTo({ top: y, behavior: immediate ? 'instant' : 'smooth' })
}

export function setupScroll(lens: Lens) {
  const visibility = ScrollTrigger.create({
    trigger: '.hero',
    start: 'top bottom',
    end: 'bottom top',
    onToggle: (self) => lens.setActive(self.isActive || self.progress === 0),
  })

  const media = gsap.matchMedia()

  media.add('(prefers-reduced-motion: no-preference)', () => {
    const instance = new Lenis({ autoRaf: false, anchors: true })
    lenis = instance
    const raf = (time: number) => instance.raf(time * 1000)
    instance.on('scroll', () => ScrollTrigger.update())
    gsap.ticker.add(raf)

    // The photo pushes in slightly as the hero leaves.
    gsap.to('.stage', {
      '--zoom': 1.14,
      ease: 'none',
      scrollTrigger: { trigger: '.hero', start: 'top top', end: 'bottom top', scrub: true },
    })

    return () => {
      gsap.ticker.remove(raf)
      instance.destroy()
      lenis = undefined
    }
  })

  // Layout can shift once fonts and photos arrive.
  const refresh = () => ScrollTrigger.refresh()
  void document.fonts.ready.then(refresh)
  addEventListener('load', refresh, { once: true })

  return () => {
    removeEventListener('load', refresh)
    visibility.kill()
    media.revert()
  }
}
