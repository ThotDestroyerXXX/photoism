import gsap from 'gsap'
import { SplitText } from 'gsap/SplitText'
import type { Lens } from '../hero/lens.ts'

/** Headline words rise while the lens finds its subject. Nothing else is held back. */
export function setupIntro(lens: Lens) {
  const media = gsap.matchMedia()

  media.add('(prefers-reduced-motion: no-preference)', () => {
    // SplitText keeps an unsplit accessible name and hides the split words.
    const split = SplitText.create('.hero h1', { type: 'words', mask: 'words', aria: 'auto' })
    gsap.from(split.words, {
      yPercent: 105,
      duration: 0.8,
      stagger: 0.07,
      ease: 'power4.out',
      onComplete: () => split.revert(),
    })
    lens.hunt()
    return () => split.revert()
  })

  return () => media.revert()
}
