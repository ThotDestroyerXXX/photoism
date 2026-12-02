import gsap from 'gsap'
import { lockScroll } from '../motion/scroll.ts'
import { FULL, type Crop, type Quad } from './math.ts'
import { contain, createMorph, rectQuad } from './morph.ts'
import type { Keeper } from './photos.ts'

/** How the section hands a photo to the viewer and takes it back. */
export interface MorphHooks {
  quad(index: number): Quad | null
  crop(index: number): Crop
  hide(index: number): void
  /** Puts the keeper in view at once, so its spot is known before the viewer closes. */
  reveal(index: number): void
  prepare?(index: number): Promise<void>
}

/** Full-screen viewer on a native dialog, which handles focus trapping and Esc. */
export function createViewer(dialog: HTMLDialogElement, entries: Keeper[], onClose: (index: number) => void) {
  const find = <T extends Element>(selector: string) => dialog.querySelector<T>(selector)!
  const media = find<HTMLElement>('.viewer__media')
  const image = find<HTMLImageElement>('.viewer__image')
  const status = find<HTMLElement>('.viewer__status')
  const title = find<HTMLElement>('.viewer__title')
  const meta = find<HTMLElement>('.viewer__meta')

  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')
  const listeners = new AbortController()
  const { signal } = listeners
  const morph = createMorph()
  let hooks: MorphHooks | undefined
  let index = 0
  let request = 0
  let busy = false
  let morphingOut = false
  let swipeStart: number | undefined

  /** Where the photo sits on screen, letterboxed in the media area. */
  const photoRect = (at: number) => contain(media.getBoundingClientRect(), entries[at].width / entries[at].height)

  async function show(next: number, arriving = false) {
    index = (next + entries.length) % entries.length
    const entry = entries[index]
    const current = ++request

    title.textContent = entry.title
    meta.textContent = `${entry.category} · ${entry.photographer} · ${index + 1} / ${entries.length}`
    gsap.killTweensOf(image)
    // The 960 px file is already cached by the section, so it shows at once while the large one loads.
    image.removeAttribute('srcset')
    image.sizes = '100vw'
    image.src = entry.src
    image.alt = entry.image.alt
    status.textContent = ''
    if (!arriving && !reducedMotion.matches) {
      gsap.fromTo(image, { opacity: 0, scale: 0.985 }, { opacity: 1, scale: 1, duration: 0.35, ease: 'power2.out' })
    }

    const loading = new Image()
    loading.sizes = '100vw'
    loading.srcset = entry.image.srcset
    loading.src = entry.src
    try {
      await loading.decode()
    } catch {
      if (current === request && !image.naturalWidth) status.textContent = 'Photo unavailable'
      return
    }
    // A newer photo may have been asked for while this one was loading.
    if (current === request) image.srcset = entry.image.srcset
  }

  async function open(at: number, withHooks?: MorphHooks) {
    if (dialog.open || busy) return
    hooks = reducedMotion.matches ? undefined : withHooks
    lockScroll(true)
    if (!hooks) {
      dialog.showModal()
      if (!reducedMotion.matches) gsap.fromTo(dialog, { opacity: 0 }, { opacity: 1, duration: 0.25 })
      void show(at)
      return
    }

    busy = true
    await hooks.prepare?.(at)
    const from = hooks.quad(at)
    dialog.classList.add('is-arriving')
    dialog.showModal()
    void show(at, true)
    if (from) {
      const rect = photoRect(at)
      await morph.run(
        {
          src: entries[at].src,
          base: rect,
          from,
          to: rectQuad(rect),
          fromCrop: hooks.crop(at),
          toCrop: FULL,
          backdrop: [0, 1],
          duration: 0.9,
        },
        () => hooks?.hide(at),
      )
    }
    await image.decode().catch(() => {})
    dialog.classList.remove('is-arriving')
    morph.remove()
    busy = false
  }

  /** Closes by flying the photo back to its place in the section. */
  async function close() {
    if (busy || !dialog.open) return
    if (!hooks) return dialog.close()

    busy = true
    const at = index
    const rect = photoRect(at)
    const src = image.currentSrc || entries[at].src
    hooks.reveal(at)
    const to = hooks.quad(at)
    morphingOut = true
    await morph.run(
      {
        src,
        base: rect,
        from: rectQuad(rect),
        to: to ?? rectQuad(rect),
        fromCrop: FULL,
        toCrop: hooks.crop(at),
        backdrop: [1, 0],
        duration: to ? 0.85 : 0.3,
      },
      () => {
        // The copy now covers the photo exactly, so the dialog can go.
        hooks?.hide(at)
        dialog.close()
      },
    )
    hooks.hide(-1)
    morph.remove()
    morphingOut = false
    busy = false
    lockScroll(false)
    entries[at].link.focus({ preventScroll: true })
  }

  find('.viewer__close').addEventListener('click', () => void close(), { signal })
  find('.viewer__prev').addEventListener('click', () => void show(index - 1), { signal })
  find('.viewer__next').addEventListener('click', () => void show(index + 1), { signal })
  dialog.addEventListener(
    'cancel',
    (event) => {
      event.preventDefault()
      void close()
    },
    { signal },
  )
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
      if (morphingOut) return
      // Closed without the flight back (no motion, or the browser forced it).
      morph.remove()
      hooks?.hide(-1)
      busy = false
      lockScroll(false)
      onClose(index)
    },
    { signal },
  )

  return {
    open: (at: number, withHooks?: MorphHooks) => void open(at, withHooks),
    destroy() {
      listeners.abort()
      morph.remove()
      if (dialog.open) dialog.close()
      lockScroll(false)
    },
  }
}
