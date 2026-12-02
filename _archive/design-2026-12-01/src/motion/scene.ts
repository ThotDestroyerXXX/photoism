import gsap from 'gsap'
import { ScrollTrigger } from 'gsap/ScrollTrigger'
import Lenis from 'lenis'

const COMPACT = '(max-width: 760px), (max-aspect-ratio: 1/1)'

/**
 * Scroll drives one timeline: the board swings back on the wall, the table comes
 * up with the album, the pages turn, and the cover closes.
 */
export function setupScene(): () => void {
  const media = gsap.matchMedia()

  media.add({ motion: '(prefers-reduced-motion: no-preference)', compact: COMPACT }, (context) => {
    const { motion, compact } = context.conditions as { motion: boolean; compact: boolean }
    const root = document.documentElement
    // Reduced motion keeps the still layout and native scrolling.
    if (!motion) {
      root.classList.remove('scene-3d')
      return
    }
    root.classList.add('scene-3d')

    const lenis = new Lenis({ autoRaf: false })
    const raf = (time: number) => lenis.raf(time * 1000)
    lenis.on('scroll', () => ScrollTrigger.update())
    gsap.ticker.add(raf)
    gsap.ticker.lagSmoothing(0)

    const board = document.querySelector<HTMLElement>('.board')!
    const table = document.querySelector<HTMLElement>('.table')!
    const book = table.querySelector<HTMLElement>('.book')!
    const rightBoard = table.querySelector<HTMLElement>('.book__board--right')!
    const basePage = table.querySelector<HTMLElement>('.page--base')!
    const leaves = gsap.utils.toArray<HTMLElement>('.leaf')
    const pages = gsap.utils.toArray<HTMLElement>('.book .page')
    const albumImages = table.querySelectorAll('img')

    // Half a page: how far the book moves to centre one side of a spread.
    const half = () => basePage.offsetWidth / 2
    const showLeft = () => half()
    const showRight = () => -half()

    leaves.forEach((leaf, i) => gsap.set(leaf, { z: leaves.length - i, rotationY: 0 }))
    gsap.set(book, { x: compact ? showLeft : 0 })

    let boardActive = true

    // Only what is on screen can be clicked or reached with the keyboard.
    const sync = () => {
      const atBoard = timeline.time() < 0.05
      if (atBoard !== boardActive) {
        boardActive = atBoard
        board.inert = !atBoard
        document.dispatchEvent(new CustomEvent('board-active', { detail: atBoard }))
      }
      if (timeline.time() > 0) albumImages.forEach((image) => (image.loading = 'eager'))

      const turned = leaves.filter((leaf) => Number(gsap.getProperty(leaf, 'rotationY')) < -90).length
      const open = timeline.time() > 1 && turned < leaves.length
      // pages: [base, front 1, back 1, front 2, back 2, ...]
      const visible = open ? [pages[turned * 2], pages[turned * 2 + 1]] : []
      pages.forEach((page) => (page.inert = !visible.includes(page)))
    }

    const timeline = gsap.timeline({
      defaults: { ease: 'none' },
      scrollTrigger: {
        trigger: '.scene',
        start: 'top top',
        end: 'bottom bottom',
        scrub: true,
        invalidateOnRefresh: true,
      },
      onUpdate: () => sync(),
    })

    // 1. The board swings back and settles higher on the wall; the table rises.
    timeline
      .fromTo(
        board,
        { scale: 1, yPercent: 0, transformOrigin: '50% 0%', transformPerspective: 1800 },
        // Raised as well as shrunk, so the headline stays whole above the table.
        { scale: compact ? 0.62 : 0.56, yPercent: compact ? -11 : -15, duration: 1.4, ease: 'power2.inOut' },
        0,
      )
      .to(board, { keyframes: { rotationX: [0, -26, 0] }, duration: 1.4, ease: 'sine.inOut' }, 0)
      .fromTo(
        table,
        { yPercent: 75, rotationX: 62, visibility: 'hidden' },
        { yPercent: 0, rotationX: 18, visibility: 'visible', duration: 1.2, ease: 'power2.out' },
        0.2,
      )
      .to({}, { duration: 0.4 })

    // 2. Turn the pages. Phones pan across each spread first.
    leaves.forEach((leaf, i) => {
      const last = i === leaves.length - 1
      if (compact) timeline.to(book, { x: showRight, duration: 0.6, ease: 'power1.inOut' }).to({}, { duration: 0.35 })

      const label = `turn-${i}`
      timeline
        .addLabel(label)
        .to(leaf, { rotationY: -180, z: i + 1, duration: 1, ease: 'power1.inOut' }, label)
        .to(leaf, { keyframes: { '--shade': [0, 0.3, 0] }, duration: 1 }, label)
      if (compact) timeline.to(book, { x: showLeft, duration: 1, ease: 'power1.inOut' }, label)
      timeline.to({}, { duration: last ? 0.05 : 0.5 })
    })

    // 3. Closed: put the empty side away and centre the cover.
    timeline
      .addLabel('closed')
      .to(rightBoard, { autoAlpha: 0, duration: 0.3 }, 'closed')
      .to(book, { x: showLeft, duration: 0.7, ease: 'power2.inOut' }, 'closed')
      .to({}, { duration: 0.4 })

    sync()

    const stop = () => lenis.stop()
    const start = () => lenis.start()
    document.addEventListener('lightbox-open', stop)
    document.addEventListener('lightbox-close', start)

    return () => {
      document.removeEventListener('lightbox-open', stop)
      document.removeEventListener('lightbox-close', start)
      board.inert = false
      pages.forEach((page) => (page.inert = false))
      document.dispatchEvent(new CustomEvent('board-active', { detail: true }))
      gsap.ticker.remove(raf)
      gsap.ticker.lagSmoothing(500, 33)
      lenis.destroy()
      root.classList.remove('scene-3d')
    }
  })

  return () => media.revert()
}
