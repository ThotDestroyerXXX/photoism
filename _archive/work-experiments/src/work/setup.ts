import gsap from 'gsap'
import { ScrollTrigger } from 'gsap/ScrollTrigger'
import { SplitText } from 'gsap/SplitText'
import { scrollToY } from '../motion/scroll.ts'
import { createCorners } from './corners.ts'
import type { GL } from './gl.ts'
import { readKeepers, readRoll } from './photos.ts'
import type { ScrollState, Variant, VariantFactory } from './variant.ts'
import { createViewer, type MorphHooks } from './viewer.ts'

const LIVE = '(prefers-reduced-motion: no-preference) and (min-height: 360px)'

/** The three experiments, each in its own chunk with Three.js. */
const VERSIONS = {
  sheet: () => import('./sheet.ts'),
  ring: () => import('./ring.ts'),
  wall: () => import('./wall.ts'),
} satisfies Record<string, () => Promise<{ default: VariantFactory }>>
type Version = keyof typeof VERSIONS

function chosen(): Version {
  const asked = new URLSearchParams(location.search).get('work')
  return asked && asked in VERSIONS ? (asked as Version) : 'sheet'
}

/** Starts fetching the chosen version's code while the loader runs. */
export const preloadWork = () => VERSIONS[chosen()]()

/**
 * Selected work. Without motion or WebGL: rows of photos by group. With them:
 * one of three experiments, picked by `?work=`, drawn by Three.js over the same links.
 */
export async function setupWork(root: HTMLElement) {
  const find = <T extends Element>(selector: string) => root.querySelector<T>(selector)!
  const version = chosen()
  const pin = find<HTMLElement>('.work__pin')
  const stage = find<HTMLElement>('.work__viewport')
  const count = find<HTMLElement>('.work__count')
  const groupName = find<HTMLElement>('.work__now-group')
  const nowShot = find<HTMLElement>('.work__now-shot')
  const nowTitle = find<HTMLElement>('.work__now-title')
  const nowBy = find<HTMLElement>('.work__now-by')
  const keepers = readKeepers(root)
  const roll = readRoll(keepers)
  const total = keepers.length
  const pad = (n: number) => String(n).padStart(2, '0')

  root.dataset.version = version
  root.querySelectorAll<HTMLAnchorElement>('.work__versions a').forEach((link) => {
    if (new URL(link.href).searchParams.get('work') === version) link.setAttribute('aria-current', 'page')
  })

  const listeners = new AbortController()
  const { signal } = listeners

  // Set only while an experiment is running.
  let live: { variant: Variant; trigger: ScrollTrigger; hooks: MorphHooks } | undefined

  /** Brings a keeper forward: scrolls the pin to it, or asks the experiment to. */
  function centre(index: number, immediate = false) {
    if (!live) {
      keepers[index].link.scrollIntoView({ block: 'center', behavior: 'instant' })
      return
    }
    const { variant, trigger } = live
    const at = variant.progressFor(index)
    if (at !== null) {
      scrollToY(trigger.start + at * (trigger.end - trigger.start), !immediate)
      if (immediate) ScrollTrigger.update()
    }
    variant.reveal(index, immediate)
  }

  const viewer = createViewer(document.querySelector<HTMLDialogElement>('.viewer')!, keepers, (index) => {
    keepers[index].link.focus({ preventScroll: true })
    centre(index, true)
  })
  const open = (index: number) => viewer.open(index, live?.hooks)

  keepers.forEach(({ link }, i) => {
    link.addEventListener(
      'click',
      (event) => {
        // Leave "open in a new tab" and friends to the browser.
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
        event.preventDefault()
        open(i)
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

  let shown = -2
  /** Labels and counter follow the keeper being shown. */
  function label(index: number) {
    if (index === shown) return
    const previous = shown
    shown = index
    if (index < 0) {
      count.textContent = `${pad(total)} kept`
      gsap.to([nowShot, groupName], { opacity: 0, duration: 0.25, overwrite: true })
      return
    }
    const entry = keepers[index]
    const newGroup = previous < 0 || entry.category !== keepers[previous]?.category
    count.textContent = `${pad(index + 1)} / ${pad(total)}`
    nowTitle.textContent = entry.title
    nowBy.textContent = entry.photographer
    groupName.textContent = entry.category
    gsap.fromTo(
      nowShot,
      { yPercent: 90, opacity: 0 },
      { yPercent: 0, opacity: 1, duration: 0.45, ease: 'expo.out', overwrite: true },
    )
    if (newGroup) {
      gsap.fromTo(
        groupName,
        { x: 140, skewX: -22, opacity: 0 },
        { x: 0, skewX: 0, opacity: 1, duration: 0.6, ease: 'expo.out', overwrite: true },
      )
    }
  }

  const [{ default: factory }, { createGL }] = await Promise.all([VERSIONS[version](), import('./gl.ts')])
  const media = gsap.matchMedia()

  media.add(LIVE, () => {
    const coarse = matchMedia('(pointer: coarse)').matches
    let gl: GL
    try {
      gl = createGL(stage, coarse ? 1.5 : 1.75)
    } catch {
      // No WebGL: the rows stay.
      return
    }
    root.classList.add('is-live')
    const variant = factory({ stage, gl, keepers, roll, coarse, setCurrent: label })
    const local = new AbortController()

    const state: ScrollState = { entry: 0, progress: 0, travel: 0 }
    // ScrollTrigger may report before both triggers exist; sync waits for them.
    let ready = false
    const entryTrigger = ScrollTrigger.create({
      trigger: root,
      start: 'top bottom',
      end: 'top top',
      onUpdate: () => sync(),
      onRefresh: () => sync(),
    })
    const trigger = ScrollTrigger.create({
      trigger: pin,
      pin,
      start: 'top top',
      end: () => `+=${variant.length * innerHeight}`,
      invalidateOnRefresh: true,
      anticipatePin: 1,
      onUpdate: () => sync(),
      onRefresh: () => sync(),
    })
    ready = true
    function sync() {
      if (!ready) return
      state.entry = entryTrigger.progress
      state.progress = trigger.progress
      state.travel =
        trigger.progress > 0 ? trigger.progress * (trigger.end - trigger.start) : (state.entry - 1) * innerHeight
      root.style.setProperty('--progress', state.progress.toFixed(4))
      root.style.setProperty('--mood', variant.mood(state).toFixed(3))
      variant.scroll(state)
    }

    const hooks: MorphHooks = {
      quad: (index) => variant.quad(index),
      crop: (index) => variant.crop(index),
      hide: (index) => variant.hide(index),
      reveal: (index) => {
        centre(index, true)
        variant.frame(0)
      },
      prepare: variant.prepareOpen && ((index) => variant.prepareOpen!(index)),
    }
    live = { variant, trigger, hooks }

    // Cursor: focus corners that lock onto keepers, or the experiment's own loupe.
    const finePointer = matchMedia('(hover: hover) and (pointer: fine)').matches
    const cursor = finePointer ? createCorners('work__cursor', root) : undefined
    const focusMark = createCorners('work__focus', root)
    if (cursor) root.classList.add('has-cursor')
    let pointer: { x: number; y: number } | undefined
    let press: { x: number; y: number; id: number } | undefined

    const toStage = (event: PointerEvent) => {
      const origin = gl.origin()
      return { x: event.clientX - origin.x, y: event.clientY - origin.y }
    }
    stage.addEventListener(
      'pointermove',
      (event) => {
        if (event.pointerType === 'mouse') pointer = toStage(event)
      },
      { signal: local.signal },
    )
    stage.addEventListener(
      'pointerleave',
      () => {
        pointer = undefined
        variant.leave()
      },
      { signal: local.signal },
    )
    stage.addEventListener(
      'pointerdown',
      (event) => {
        if (!event.isPrimary || event.button > 0) return
        if (event.pointerType !== 'mouse') variant.leave()
        press = { ...toStage(event), id: event.pointerId }
      },
      { signal: local.signal },
    )
    stage.addEventListener(
      'pointerup',
      (event) => {
        if (!press || press.id !== event.pointerId) return
        const at = toStage(event)
        const moved = Math.hypot(at.x - press.x, at.y - press.y)
        press = undefined
        if (moved > 6) return
        const result = variant.click(at.x, at.y)
        if (!result) return
        if (result.open) open(result.keeper)
        else centre(result.keeper)
      },
      { signal: local.signal },
    )
    stage.addEventListener('pointercancel', () => (press = undefined), { signal: local.signal })

    let focused = -1
    keepers.forEach(({ link }, i) => {
      link.addEventListener('focus', () => (focused = link.matches(':focus-visible') ? i : -1), {
        signal: local.signal,
      })
      link.addEventListener('blur', () => (focused = -1), { signal: local.signal })
    })

    // Draw only while the section is on screen and the tab is showing.
    let onScreen = false
    const watch = new IntersectionObserver(([entry]) => (onScreen = entry.isIntersecting), { rootMargin: '15% 0px' })
    watch.observe(root)
    const tick = (_time: number, delta: number) => {
      if (!onScreen || document.hidden) return
      const dt = Math.min(delta, 64)
      variant.frame(dt)
      const viewerUp = document.documentElement.classList.contains('viewer-open')
      if (cursor) {
        const hover = pointer && !viewerUp ? variant.pointer(pointer.x, pointer.y) : undefined
        let target = null
        if (pointer && hover && hover.mode !== 'loupe') {
          const origin = gl.origin()
          const box = hover.mode === 'lock' && hover.keeper >= 0 ? variant.bounds(hover.keeper) : null
          target = box
            ? { left: box.left - 10, top: box.top - 10, width: box.width + 20, height: box.height + 20 }
            : { left: origin.x + pointer.x - 13, top: origin.y + pointer.y - 13, width: 26, height: 26 }
        }
        cursor.update(target, dt, 55)
        stage.classList.toggle('is-over-keeper', (hover?.keeper ?? -1) >= 0)
      }
      const box = focused >= 0 && !viewerUp ? variant.bounds(focused) : null
      focusMark.update(box && { left: box.left - 8, top: box.top - 8, width: box.width + 16, height: box.height + 16 }, dt)
    }
    gsap.ticker.add(tick)

    const resize = new ResizeObserver(() => {
      if (gl.measure()) variant.resize()
    })
    resize.observe(stage)

    // A lost context cannot be trusted to come back whole: fall back to the rows.
    gl.canvas.addEventListener(
      'webglcontextlost',
      () => {
        media.revert()
        ScrollTrigger.refresh()
      },
      { signal: local.signal },
    )

    const split = SplitText.create(find<HTMLElement>('h2'), { type: 'words', mask: 'words', aria: 'auto' })
    gsap.from(split.words, {
      yPercent: 105,
      duration: 0.6,
      stagger: 0.07,
      ease: 'expo.out',
      scrollTrigger: { trigger: root, start: 'top 70%', once: true },
      onComplete: () => split.revert(),
    })

    sync()

    return () => {
      local.abort()
      gsap.ticker.remove(tick)
      watch.disconnect()
      resize.disconnect()
      split.revert()
      entryTrigger.kill()
      trigger.kill()
      cursor?.destroy()
      focusMark.destroy()
      variant.destroy()
      gl.dispose()
      gsap.killTweensOf([groupName, nowShot])
      gsap.set([groupName, nowShot], { clearProps: 'all' })
      root.classList.remove('is-live', 'has-cursor')
      root.style.removeProperty('--mood')
      root.style.removeProperty('--progress')
      live = undefined
      shown = -2
    }
  })

  return () => {
    listeners.abort()
    media.revert()
    viewer.destroy()
  }
}
