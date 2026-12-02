import gsap from 'gsap'
import { ScrollTrigger } from 'gsap/ScrollTrigger'
import { SplitText } from 'gsap/SplitText'
import { siteCursor } from '../motion/cursor.ts'
import { createCorners } from './corners.ts'
import { createEdges } from './edges.ts'
import type { GL } from './gl.ts'
import { FULL } from './math.ts'
import { readKeepers, readRoll } from './photos.ts'
import { createViewer, type MorphHooks } from './viewer.ts'
import type { ScrollState, Wall } from './wall.ts'

const LIVE = '(prefers-reduced-motion: no-preference) and (min-height: 360px)'

/** The wall and Three.js, in their own chunks. Called early so they download while the loader runs. */
export const preloadWork = () => Promise.all([import('./wall.ts'), import('./gl.ts')])

/**
 * Selected work. Without motion or WebGL: rows of photos by group. With them:
 * a wide-angle wall drawn by Three.js over the same links.
 */
export async function setupWork(root: HTMLElement) {
  const find = <T extends Element>(selector: string) => root.querySelector<T>(selector)!
  const pin = find<HTMLElement>('.work__pin')
  const stage = find<HTMLElement>('.work__viewport')
  const head = find<HTMLElement>('.work__head')
  const count = find<HTMLElement>('.work__count')
  const keepers = readKeepers(root)
  const roll = readRoll(keepers)
  const total = keepers.length
  const pad = (n: number) => String(n).padStart(2, '0')

  const listeners = new AbortController()
  const { signal } = listeners

  // Set only while the wall is running.
  let live:
    | { wall: Wall; trigger: ScrollTrigger; hooks: MorphHooks; edges: ReturnType<typeof createEdges> }
    | undefined

  /** Brings a keeper forward: the wall glides it to the centre; the rows scroll to it. */
  function centre(index: number, immediate = false) {
    if (!live) {
      keepers[index].link.scrollIntoView({ block: 'center', behavior: 'instant' })
      return
    }
    // Tabbing in from above or below: show the whole pinned wall, not just the edge of it.
    const { start, end } = live.trigger
    if (scrollY < start - 1 || scrollY > end + 1) {
      window.scrollTo({ top: Math.min(end, Math.max(start, scrollY)), behavior: 'instant' })
      // Apply the new scroll now, so the wall's drift is current before it glides.
      ScrollTrigger.update()
    }
    live.wall.reveal(index, immediate)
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
  /** The counter and the edge print follow the keeper being shown. */
  function label(index: number) {
    if (index === shown) return
    shown = index
    if (index < 0) {
      count.textContent = `${pad(total)} kept`
      live?.edges.label(null)
      return
    }
    const { category, title, photographer } = keepers[index]
    const frame = pad(index + 1)
    count.textContent = `${frame} / ${pad(total)}`
    // Left edge: what and which frame. Right edge: who, on the half frame.
    live?.edges.label([`${category} ▸ ${title} ▸ ${frame}`, `${photographer} ▸ ${frame}A`])
  }

  const [{ default: createWall }, { createGL }] = await preloadWork()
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
    // The live layout changes the stage size; measure it before anything lays out.
    gl.measure()
    const edges = createEdges(stage, head, coarse ? 'Swipe to look around' : 'Drag to look around')
    edges.layout(gl.height, coarse)
    const wall = createWall({ stage, gl, keepers, roll, coarse, setCurrent: label })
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
      end: () => `+=${wall.length * innerHeight}`,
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
      root.style.setProperty('--mood', wall.mood(state).toFixed(3))
      wall.scroll(state)
    }

    const hooks: MorphHooks = {
      quad: (index) => wall.quad(index),
      crop: () => FULL,
      hide: (index) => wall.hide(index),
      reveal: (index) => {
        wall.reveal(index, true)
        wall.frame(0)
      },
      prepare: (index) => wall.prepareOpen(index),
    }
    live = { wall, trigger, hooks, edges }

    // The site cursor's corners lock onto keepers; keyboard focus gets its own mark.
    const focusMark = createCorners('work__focus', root)
    if (siteCursor.active) root.classList.add('has-cursor')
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
        wall.leave()
      },
      { signal: local.signal },
    )
    stage.addEventListener(
      'pointerdown',
      (event) => {
        if (!event.isPrimary || event.button > 0) return
        if (event.pointerType !== 'mouse') wall.leave()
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
        if (moved > 6) {
          edges.hideHint()
          return
        }
        const keeper = wall.click(at.x, at.y)
        if (keeper >= 0) open(keeper)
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
      wall.frame(dt)
      const viewerUp = document.documentElement.classList.contains('viewer-open')
      if (siteCursor.active) {
        // Over a keeper the corners lock round it; elsewhere they stay the site's small mark.
        const keeper = pointer && !viewerUp ? wall.pointer(pointer.x, pointer.y) : -1
        const box = keeper >= 0 ? wall.bounds(keeper) : null
        siteCursor.frame(root, box && { left: box.left - 10, top: box.top - 10, width: box.width + 20, height: box.height + 20 })
      }
      // The edge print runs with the wall; the label sits level with its keeper.
      const shownBox = shown >= 0 ? wall.bounds(shown) : null
      edges.update(wall.run(), shownBox ? shownBox.top + shownBox.height / 2 - gl.origin().y : null)

      const box = focused >= 0 && !viewerUp ? wall.bounds(focused) : null
      focusMark.update(box && { left: box.left - 8, top: box.top - 8, width: box.width + 16, height: box.height + 16 }, dt)
    }
    gsap.ticker.add(tick)

    const resize = new ResizeObserver(() => {
      if (!gl.measure()) return
      wall.resize()
      edges.layout(gl.height, coarse)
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
      siteCursor.frame(root, null)
      focusMark.destroy()
      wall.destroy()
      gl.dispose()
      edges.destroy()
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
