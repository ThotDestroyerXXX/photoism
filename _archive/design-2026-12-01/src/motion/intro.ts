import gsap from 'gsap'
import { SplitText } from 'gsap/SplitText'

declare global {
  interface Window {
    introFailsafe?: number
  }
}

/** The note goes up, the headline arrives word by word, then photos are pinned one by one. */
export function setupIntro(): () => void {
  const root = document.documentElement
  // The class is absent under reduced motion, or if the failsafe already ran.
  if (!root.classList.contains('intro')) return () => {}
  clearTimeout(window.introFailsafe)

  const skipEvents = ['pointerdown', 'keydown'] as const
  const context = gsap.context(() => {})
  let timeline: gsap.core.Timeline | undefined
  let skipped = false
  let cancelled = false

  const skip = () => {
    skipped = true
    timeline?.progress(1)
  }
  const removeSkip = () => skipEvents.forEach((type) => window.removeEventListener(type, skip, true))
  // Capture phase, because dragging stops these events before they bubble.
  skipEvents.forEach((type) => window.addEventListener(type, skip, true))

  // Wait briefly for fonts so words are split at their final size.
  const fonts = Promise.race([document.fonts.ready, new Promise((resolve) => setTimeout(resolve, 800))])

  fonts.then(() => {
    if (cancelled) return
    context.add(() => {
      const split = SplitText.create('#board-title', { type: 'words', aria: 'auto' })

      timeline = gsap
        .timeline({ onComplete: removeSkip })
        .from('.note', { y: -24, scale: 1.08, opacity: 0, duration: 0.6, ease: 'back.out(1.6)' })
        .from(split.words, { yPercent: 45, opacity: 0, duration: 0.7, ease: 'power3.out', stagger: 0.09 }, '-=0.3')
        .from(
          '.print__enter',
          {
            y: -40,
            scale: 1.3,
            rotation: () => gsap.utils.random(-14, 14),
            opacity: 0,
            duration: 0.65,
            ease: 'back.out(1.5)',
            stagger: { each: 0.08, from: 'random' },
          },
          '-=0.45',
        )

      // The starting states are applied now, so the board can be shown.
      root.classList.remove('intro')
      if (skipped) timeline.progress(1)
    })
  })

  return () => {
    cancelled = true
    context.revert()
    removeSkip()
    root.classList.remove('intro')
  }
}
