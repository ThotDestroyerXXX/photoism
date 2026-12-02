import gsap from 'gsap'
import { ScrollTrigger } from 'gsap/ScrollTrigger'
import { SplitText } from 'gsap/SplitText'
import { scrollToY } from '../motion/scroll.ts'
import { createViewer, type Entry } from './viewer.ts'

/** Wide and tall enough for pinning, and motion is welcome. */
const PINNED = '(min-width: 761px) and (min-height: 560px) and (prefers-reduced-motion: no-preference)'
/** Page scroll needed per pixel of sideways travel. */
const SCROLL_RATIO = 0.8

export function setupWork(root: HTMLElement) {
  const find = <T extends Element>(selector: string) => root.querySelector<T>(selector)!
  const pin = find<HTMLElement>('.work__pin')
  const viewport = find<HTMLElement>('.work__viewport')
  const track = find<HTMLElement>('.work__track')
  const count = find<HTMLElement>('.work__count')
  const shots = [...root.querySelectorAll<HTMLElement>('.shot')]
  const links = shots.map((shot) => shot.querySelector<HTMLAnchorElement>('.shot__open')!)

  const listeners = new AbortController()
  const { signal } = listeners
  let trigger: ScrollTrigger | undefined
  let active = -1
  let frame = 0

  const corners = links.map((link) => {
    const element = document.createElement('span')
    element.className = 'shot__corners focus-corners'
    element.setAttribute('aria-hidden', 'true')
    element.innerHTML = '<i></i><i></i><i></i><i></i>'
    link.append(element)
    return element
  })
  root.classList.add('is-ready')

  const middle = (element: Element) => {
    const box = element.getBoundingClientRect()
    return box.left + box.width / 2
  }
  /** A photo's centre measured along the strip, whatever its current offset. */
  const along = (i: number) => middle(links[i]) - track.getBoundingClientRect().left
  const last = shots.length - 1

  /** Marks the photo nearest the centre and moves the counter and progress line. */
  function update() {
    const centre = middle(viewport)
    let nearest = 0
    links.forEach((link, i) => {
      if (Math.abs(middle(link) - centre) < Math.abs(middle(links[nearest]) - centre)) nearest = i
    })
    const travel = viewport.scrollWidth - viewport.clientWidth
    const progress = trigger ? trigger.progress : travel > 0 ? viewport.scrollLeft / travel : 0
    root.style.setProperty('--progress', String(progress))
    if (nearest === active) return
    active = nearest
    shots.forEach((shot, i) => shot.classList.toggle('is-active', i === active))
    count.textContent = `0${active + 1} / 0${shots.length}`
  }

  const schedule = () => {
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(update)
  }

  /** In the native scroller, leave room for the first and last photos to be centred. */
  function pad() {
    track.style.paddingInline = ''
    if (trigger) return
    const gutter = parseFloat(getComputedStyle(track).paddingLeft)
    const before = viewport.clientWidth / 2 - (along(0) - gutter)
    const after = (viewport.clientWidth - links[last].offsetWidth) / 2
    track.style.paddingLeft = `${Math.max(gutter, before)}px`
    track.style.paddingRight = `${Math.max(gutter, after)}px`
  }

  function centre(i: number) {
    if (trigger) {
      const progress = (along(i) - along(0)) / (along(last) - along(0))
      scrollToY(trigger.start + progress * (trigger.end - trigger.start))
    } else {
      viewport.scrollBy({ left: middle(links[i]) - middle(viewport), behavior: 'instant' })
    }
    schedule()
  }

  const entries: Entry[] = shots.map((shot) => ({
    image: shot.querySelector('img')!,
    title: shot.querySelector('.shot__title')!.textContent!,
    category: shot.closest('.work__group')!.querySelector('h3')!.textContent!,
    photographer: shot.querySelector('.shot__by')!.textContent!,
  }))
  const viewer = createViewer(document.querySelector<HTMLDialogElement>('.viewer')!, entries, (i) => {
    links[i].focus({ preventScroll: true })
    centre(i)
  })

  links.forEach((link, i) => {
    link.addEventListener(
      'click',
      (event) => {
        // Leave "open in a new tab" and friends to the browser.
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
        event.preventDefault()
        viewer.open(i)
      },
      { signal },
    )
    link.addEventListener(
      'focus',
      () => {
        // Keyboard only. Wait a frame so the browser's own focus scroll comes first.
        if (link.matches(':focus-visible')) requestAnimationFrame(() => centre(i))
      },
      { signal },
    )
  })

  viewport.addEventListener('scroll', schedule, { signal, passive: true })
  const resize = new ResizeObserver(() => {
    pad()
    schedule()
  })
  resize.observe(viewport)

  // Fetch the whole strip shortly before it arrives, so nothing pops in sideways.
  const near = new IntersectionObserver(
    ([entry]) => {
      if (!entry.isIntersecting) return
      entries.forEach(({ image }) => (image.loading = 'eager'))
      near.disconnect()
    },
    { rootMargin: '100% 0px' },
  )
  near.observe(root)

  const media = gsap.matchMedia()

  media.add(PINNED, () => {
    root.classList.add('is-pinned')
    viewport.scrollLeft = 0
    track.style.paddingInline = ''
    const from = () => viewport.clientWidth / 2 - along(0)
    const to = () => viewport.clientWidth / 2 - along(last)

    const tween = gsap.fromTo(
      track,
      { x: from },
      {
        x: to,
        ease: 'none',
        scrollTrigger: {
          trigger: pin,
          pin,
          start: 'top top',
          end: () => `+=${(from() - to()) * SCROLL_RATIO}`,
          scrub: true,
          invalidateOnRefresh: true,
          anticipatePin: 1,
          onUpdate: schedule,
          onRefresh: schedule,
        },
      },
    )
    trigger = tween.scrollTrigger
    schedule()

    return () => {
      trigger = undefined
      root.classList.remove('is-pinned')
      requestAnimationFrame(() => {
        pad()
        schedule()
      })
    }
  })

  media.add('(prefers-reduced-motion: no-preference)', () => {
    const split = SplitText.create(find<HTMLElement>('h2'), { type: 'words', mask: 'words', aria: 'auto' })
    gsap.from(split.words, {
      yPercent: 105,
      duration: 0.8,
      stagger: 0.08,
      ease: 'power4.out',
      scrollTrigger: { trigger: root, start: 'top 70%', once: true },
      onComplete: () => split.revert(),
    })
    return () => split.revert()
  })

  pad()
  update()

  return () => {
    listeners.abort()
    resize.disconnect()
    near.disconnect()
    cancelAnimationFrame(frame)
    media.revert()
    viewer.destroy()
    corners.forEach((element) => element.remove())
    root.classList.remove('is-ready')
  }
}
