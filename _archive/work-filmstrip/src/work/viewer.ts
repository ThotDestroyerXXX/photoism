import gsap from 'gsap'
import { lockScroll } from '../motion/scroll.ts'

export interface Entry {
  image: HTMLImageElement
  title: string
  category: string
  photographer: string
}

/** Full-screen viewer on a native dialog, which handles focus trapping and Esc. */
export function createViewer(dialog: HTMLDialogElement, entries: Entry[], onClose: (index: number) => void) {
  const find = <T extends Element>(selector: string) => dialog.querySelector<T>(selector)!
  const media = find<HTMLElement>('.viewer__media')
  const image = find<HTMLImageElement>('.viewer__image')
  const status = find<HTMLElement>('.viewer__status')
  const title = find<HTMLElement>('.viewer__title')
  const meta = find<HTMLElement>('.viewer__meta')

  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')
  const listeners = new AbortController()
  const { signal } = listeners
  let index = 0
  let request = 0
  let swipeStart: number | undefined

  async function show(next: number) {
    index = (next + entries.length) % entries.length
    const entry = entries[index]
    const current = ++request

    title.textContent = entry.title
    meta.textContent = `${entry.category} · ${entry.photographer} · ${index + 1} / ${entries.length}`
    gsap.killTweensOf(image)
    image.removeAttribute('srcset')
    image.removeAttribute('src')
    status.textContent = 'Loading…'

    const loading = new Image()
    loading.sizes = '100vw'
    loading.srcset = entry.image.srcset
    loading.src = entry.image.src
    try {
      await loading.decode()
    } catch {
      if (current === request) status.textContent = 'Photo unavailable'
      return
    }
    // A newer photo may have been asked for while this one was loading.
    if (current !== request) return

    image.sizes = '100vw'
    image.srcset = entry.image.srcset
    image.src = entry.image.src
    image.alt = entry.image.alt
    status.textContent = ''
    if (!reducedMotion.matches) {
      gsap.fromTo(image, { opacity: 0, scale: 0.985 }, { opacity: 1, scale: 1, duration: 0.35, ease: 'power2.out' })
    }
  }

  find('.viewer__close').addEventListener('click', () => dialog.close(), { signal })
  find('.viewer__prev').addEventListener('click', () => void show(index - 1), { signal })
  find('.viewer__next').addEventListener('click', () => void show(index + 1), { signal })
  dialog.addEventListener(
    'keydown',
    (event) => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
      event.preventDefault()
      void show(index + (event.key === 'ArrowRight' ? 1 : -1))
    },
    { signal },
  )
  media.addEventListener(
    'pointerdown',
    (event) => {
      swipeStart = event.pointerType === 'mouse' || !event.isPrimary ? undefined : event.clientX
    },
    { signal },
  )
  media.addEventListener(
    'pointerup',
    (event) => {
      if (swipeStart === undefined) return
      const distance = event.clientX - swipeStart
      swipeStart = undefined
      if (Math.abs(distance) > 50) void show(index + (distance < 0 ? 1 : -1))
    },
    { signal },
  )
  media.addEventListener('pointercancel', () => (swipeStart = undefined), { signal })
  dialog.addEventListener(
    'close',
    () => {
      lockScroll(false)
      onClose(index)
    },
    { signal },
  )

  return {
    open(at: number) {
      lockScroll(true)
      dialog.showModal()
      if (!reducedMotion.matches) gsap.fromTo(dialog, { opacity: 0 }, { opacity: 1, duration: 0.25 })
      void show(at)
    },
    destroy() {
      listeners.abort()
      if (dialog.open) dialog.close()
      lockScroll(false)
    },
  }
}
