import gsap from 'gsap'
import { createCorners } from '../work/corners.ts'
import type { Box } from '../work/math.ts'

/** A mouse or trackpad. Touch screens keep no cursor at all. */
const FINE = '(hover: hover) and (pointer: fine)'
const STILL = '(prefers-reduced-motion: reduce)'

/** Things that do something when clicked: the corners frame them. */
const ACTIONS = 'a[href], button, label, select, summary, [role="button"], input'
/** Where typing goes: the dot becomes a caret. */
const TYPED =
  'textarea, [contenteditable]:not([contenteditable="false"]), input:not([type="checkbox"], [type="radio"], [type="button"], [type="submit"], [type="reset"], [type="file"], [type="range"], [type="color"], [type="image"])'
/** A target bigger than this share of the screen is a region, not a button: no framing. */
const LARGEST = 0.4

let active = false
let claim: { owner: Element; box: Box } | null = null

/** The one cursor for the whole site: focus corners trailing an exact dot. */
export const siteCursor = {
  /** True while the custom cursor replaces the system one. */
  get active() {
    return active
  },
  /**
   * Frames `box` (viewport pixels) while the pointer is over `owner`, for
   * targets drawn on a canvas. Null hands the cursor back.
   */
  frame(owner: Element, box: Box | null) {
    if (box) claim = { owner, box }
    else if (claim?.owner === owner) claim = null
  },
}

/** Turns the custom cursor on for mice and trackpads, and off again if the pointer changes. */
export function setupCursor() {
  const fine = matchMedia(FINE)
  let stop: (() => void) | undefined
  const sync = () => {
    stop?.()
    stop = fine.matches ? start() : undefined
  }
  fine.addEventListener('change', sync)
  sync()
  return () => {
    fine.removeEventListener('change', sync)
    stop?.()
  }
}

interface Target {
  /** The control the corners frame, if any. */
  lock: Element | null
  typed: boolean
  /** A region that frames the pointer itself, like the hero's lens: only the dot shows. */
  point: boolean
  disabled: boolean
  light: boolean
  /** Caret height for typed fields, in pixels. */
  caret: number
}

const NOTHING: Target = { lock: null, typed: false, point: false, disabled: false, light: false, caret: 20 }

function read(element: Element | null): Target {
  if (!element) return NOTHING
  const typed = element.closest(TYPED)
  const lock = typed ?? element.closest(ACTIONS)
  const style = getComputedStyle(lock ?? element)
  return {
    lock,
    typed: typed !== null,
    point: !lock && element.closest('[data-cursor="point"]') !== null,
    disabled: lock?.matches(':disabled, [aria-disabled="true"]') ?? false,
    light: style.getPropertyValue('--cursor-tone').trim() === 'light',
    caret: Math.round(Math.min(32, Math.max(14, parseFloat(style.fontSize) * 1.3))),
  }
}

function start() {
  const root = document.documentElement
  const still = matchMedia(STILL)
  const host = document.createElement('div')
  host.className = 'cursor'
  host.setAttribute('aria-hidden', 'true')
  const frame = createCorners('cursor__frame', host)
  const point = document.createElement('div')
  point.className = 'cursor__point'
  host.append(point)
  document.body.append(host)
  root.classList.add('has-custom-cursor')
  active = true

  let x = 0
  let y = 0
  let seen = false
  let pressed = false
  let stale = true
  let sinceRead = 0
  let under: Element | null = null
  let target = NOTHING
  const local = new AbortController()
  const options = { capture: true, passive: true, signal: local.signal }

  const hide = () => {
    seen = false
    pressed = false
  }
  addEventListener(
    'pointermove',
    (event) => {
      if (event.pointerType !== 'mouse') return hide()
      x = event.clientX
      y = event.clientY
      seen = true
      stale = true
    },
    options,
  )
  addEventListener(
    'pointerdown',
    (event) => {
      if (event.pointerType !== 'mouse') return hide()
      x = event.clientX
      y = event.clientY
      seen = true
      stale = true
      if (event.button === 0) pressed = true
    },
    options,
  )
  for (const type of ['pointerup', 'pointercancel'] as const) addEventListener(type, () => (pressed = false), options)
  // Leaving the window: no event says where the pointer went, so the cursor waits for it to come back.
  addEventListener('mouseout', (event) => event.relatedTarget === null && hide(), options)
  // Scrolling moves the page under a still pointer.
  addEventListener('scroll', () => (stale = true), options)
  // A dragged link or photo would bring the system cursor back.
  addEventListener(
    'dragstart',
    (event) => {
      if ((event.target as Element | null)?.closest?.('a, img')) event.preventDefault()
    },
    { capture: true, signal: local.signal },
  )

  // A modal dialog sits in the top layer, above every z-index: the cursor moves in with it.
  const modal = () => {
    try {
      return document.querySelector('dialog:modal')
    } catch {
      return document.querySelector('dialog[open]')
    }
  }
  const rehome = () => {
    const parent = modal() ?? document.body
    if (host.parentElement !== parent) parent.append(host)
    stale = true
  }
  const dialogs = new MutationObserver(rehome)
  dialogs.observe(document.body, { subtree: true, attributeFilter: ['open'] })

  const show = (element: Element, name: string, on: boolean) => {
    if (element.classList.contains(name) !== on) element.classList.toggle(name, on)
  }

  const tick = (_time: number, delta: number) => {
    const dt = Math.min(delta, 64)
    show(point, 'is-shown', seen)
    if (!seen) {
      frame.update(null, dt)
      return
    }
    // What is under the pointer: on every move or scroll, and now and then for things that move by themselves.
    sinceRead += dt
    if (stale || sinceRead > 250) {
      under = document.elementFromPoint(x, y)
      target = read(under)
      stale = false
      sinceRead = 0
      host.style.setProperty('--caret', `${target.caret}px`)
    }

    let box: Box | null = null
    const lockBox = target.lock?.getBoundingClientRect()
    const claimed = claim !== null && claim.owner.contains(under)
    if (claimed) {
      box = claim!.box
    } else if (lockBox && lockBox.width * lockBox.height < LARGEST * innerWidth * innerHeight) {
      const pad = pressed && !target.disabled ? 3 : 6
      box = { left: lockBox.left - pad, top: lockBox.top - pad, width: lockBox.width + pad * 2, height: lockBox.height + pad * 2 }
    } else if (!target.point) {
      const size = pressed ? 18 : 26
      box = { left: x - size / 2, top: y - size / 2, width: size, height: size }
    }
    frame.update(box, dt, still.matches ? 0.001 : 55)

    point.style.transform = `translate(${x}px, ${y}px)`
    show(host, 'is-typing', target.typed && !claimed)
    show(host, 'is-light', target.light)
    show(host, 'is-disabled', target.disabled && !claimed)
    show(host, 'is-pressed', pressed)
  }
  gsap.ticker.add(tick)

  return () => {
    local.abort()
    dialogs.disconnect()
    gsap.ticker.remove(tick)
    frame.destroy()
    host.remove()
    root.classList.remove('has-custom-cursor')
    active = false
    claim = null
  }
}
