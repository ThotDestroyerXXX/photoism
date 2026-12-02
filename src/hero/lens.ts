import gsap from 'gsap'
import { frames, preloadFrame, type Frame } from './frames.ts'
import { clamp, coverPoint, keepInside, type Point } from './geometry.ts'

const ZOOM = 1.05

export interface Lens {
  /** The autofocus "hunt" that opens the page. */
  hunt(): void
  /** Stops pointer tracking work while the hero is offscreen. */
  setActive(active: boolean): void
  destroy(): void
}

export function createLens(root: HTMLElement): Lens {
  const find = <T extends Element>(selector: string) => root.querySelector<T>(selector)!
  const stage = find<HTMLElement>('.stage')
  const layers = find<HTMLElement>('.stage__layers')
  const softImage = find<HTMLImageElement>('.stage__soft img')
  const sharpImage = find<HTMLImageElement>('.stage__sharp img')
  const flash = find<HTMLElement>('.flash')
  const shutter = find<HTMLButtonElement>('.shutter')
  const count = find<HTMLElement>('.meta__count')
  const category = find<HTMLElement>('.meta__category')
  const credit = find<HTMLElement>('.meta__credit')
  const announce = find<HTMLElement>('[data-announce]')

  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')
  const listeners = new AbortController()
  const { signal } = listeners

  // One state and one render: pointer, hunt and shutter never write the DOM directly.
  const state = { x: 0, y: 0, w: 0, h: 0 }
  const target: Point = { x: 0, y: 0 }
  let side = 0
  let index = 0
  let busy = false
  let active = true
  let destroyed = false
  let following = false
  let touching = false
  let pointerType = 'mouse'
  let tween: gsap.core.Animation | undefined

  const box = () => ({ width: stage.clientWidth, height: stage.clientHeight })

  function render() {
    stage.style.setProperty('--x', `${state.x}px`)
    stage.style.setProperty('--y', `${state.y}px`)
    stage.style.setProperty('--w', `${state.w}px`)
    stage.style.setProperty('--h', `${state.h}px`)
  }

  function subject(frame: Frame = frames[index]) {
    const point = coverPoint(box(), frame, frame.position, frame.focus, ZOOM)
    return keepInside(point, side, box())
  }

  function measure() {
    side = clamp(Math.min(innerWidth, innerHeight) * 0.26, 150, 300)
  }

  function rest() {
    stopFollow()
    Object.assign(state, subject(), { w: side, h: side })
    stage.classList.remove('is-hunting')
    render()
  }

  function step(_time: number, delta: number) {
    const ease = reducedMotion.matches ? 1 : 1 - Math.exp(-delta / 90)
    state.x += (target.x - state.x) * ease
    state.y += (target.y - state.y) * ease
    state.w += (side - state.w) * ease
    state.h += (side - state.h) * ease
    const settled = Math.hypot(target.x - state.x, target.y - state.y) < 0.5 && Math.abs(side - state.w) < 0.5
    if (settled) {
      Object.assign(state, target, { w: side, h: side })
      stopFollow()
      stage.classList.remove('is-hunting')
    }
    render()
  }

  function follow(point: Point) {
    if (busy || !active) return
    cancelTween()
    Object.assign(target, keepInside(point, side, box()))
    stage.classList.add('is-hunting')
    if (!following) {
      following = true
      gsap.ticker.add(step)
    }
  }

  function cancelTween() {
    tween?.kill()
    tween = undefined
  }

  function stopFollow() {
    following = false
    gsap.ticker.remove(step)
  }

  const local = (event: PointerEvent): Point => {
    const bounds = stage.getBoundingClientRect()
    return { x: event.clientX - bounds.left, y: event.clientY - bounds.top }
  }

  function show(next: number) {
    index = next
    const frame = frames[index]
    stage.classList.remove('is-missing')
    for (const image of [softImage, sharpImage]) {
      image.srcset = frame.srcset
      image.src = frame.src
      image.style.objectPosition = `${frame.position.x * 100}% ${frame.position.y * 100}%`
    }
    sharpImage.alt = frame.alt
    count.textContent = `0${index + 1} / 0${frames.length}`
    category.textContent = frame.category
    credit.textContent = frame.photographer
    announce.textContent = `Photo ${index + 1} of ${frames.length}: ${frame.category}. ${frame.alt}`
  }

  /** Swaps the photo under a fading copy of the old one. */
  function crossfade(next: number) {
    const ghost = layers.cloneNode(true) as HTMLElement
    ghost.setAttribute('aria-hidden', 'true')
    ghost.querySelectorAll('img').forEach((image) => (image.alt = ''))
    layers.after(ghost)
    show(next)
    return gsap.to(ghost, { opacity: 0, duration: 0.5, ease: 'power2.inOut', onComplete: () => ghost.remove() })
  }

  function setBusy(value: boolean) {
    busy = value
    shutter.setAttribute('aria-disabled', String(value))
  }

  async function shoot() {
    if (busy) return
    setBusy(true)
    stopFollow()
    cancelTween()
    const next = (index + 1) % frames.length
    const ready = preloadFrame(frames[next], sharpImage.sizes)

    if (reducedMotion.matches) {
      await ready
      if (destroyed) return
      show(next)
      rest()
      setBusy(false)
      return
    }

    // Open the square to the whole frame, take the picture, hold it.
    stage.classList.remove('is-hunting')
    const { width, height } = box()
    await gsap.to(state, {
      x: width / 2,
      y: height / 2,
      w: width,
      h: height,
      duration: 0.55,
      ease: 'expo.inOut',
      onUpdate: render,
    })
    await gsap
      .timeline()
      .to(flash, { opacity: 0.65, duration: 0.06, ease: 'none' })
      .to(flash, { opacity: 0, duration: 0.4, ease: 'power2.out' })
      .to({}, { duration: 0.6 })

    await ready
    if (destroyed) return
    crossfade(next)
    stage.classList.add('is-hunting')
    await gsap.to(state, {
      ...subject(),
      w: side,
      h: side,
      duration: 0.8,
      ease: 'power3.inOut',
      onUpdate: render,
    })
    stage.classList.remove('is-hunting')
    setBusy(false)
  }

  stage.addEventListener(
    'pointerdown',
    (event) => {
      pointerType = event.pointerType
      if (event.target === shutter || event.pointerType === 'mouse') return
      touching = true
      follow(local(event))
    },
    { signal },
  )
  stage.addEventListener(
    'pointermove',
    (event) => {
      if (event.target === shutter) return
      if (event.pointerType === 'mouse' || touching) follow(local(event))
    },
    { signal },
  )
  stage.addEventListener(
    'pointerleave',
    (event) => {
      if (event.pointerType === 'mouse') follow(subject())
    },
    { signal },
  )
  for (const type of ['pointerup', 'pointercancel'] as const) {
    stage.addEventListener(type, () => (touching = false), { signal })
  }
  // A mouse click on the photo takes the shot; a touch only moves the square.
  stage.addEventListener(
    'click',
    (event) => {
      if (event.target !== shutter && pointerType === 'mouse') void shoot()
    },
    { signal },
  )
  shutter.addEventListener('click', () => void shoot(), { signal })
  const missing = () => stage.classList.add('is-missing')
  sharpImage.addEventListener('error', missing, { signal })
  // The first photo may have failed before this script ran.
  if (sharpImage.complete && !sharpImage.naturalWidth) missing()

  const settle = () => {
    touching = false
    if (busy) return
    cancelTween()
    rest()
  }
  addEventListener('blur', settle, { signal })
  document.addEventListener('visibilitychange', settle, { signal })

  function hunt() {
    if (reducedMotion.matches) return
    const end = subject()
    Object.assign(state, keepInside({ x: end.x - side * 0.7, y: end.y + side * 0.35 }, side * 1.5, box()), {
      w: side * 1.5,
      h: side * 1.5,
    })
    stage.classList.add('is-hunting')
    render()
    tween = gsap
      .timeline({ delay: 0.35, onUpdate: render, onComplete: () => stage.classList.remove('is-hunting') })
      .to(state, { x: end.x + side * 0.12, y: end.y - side * 0.08, w: side * 0.8, h: side * 0.8, duration: 0.7, ease: 'power3.inOut' })
      .to(state, { x: end.x, y: end.y, w: side * 1.14, h: side * 1.14, duration: 0.3, ease: 'power2.inOut' })
      .to(state, { w: side, h: side, duration: 0.25, ease: 'power2.out' })
  }

  // A size change mid-hunt (a late web font, for example) restarts the hunt.
  // The observer also reports the starting size, which is not a change.
  let observed = ''
  const resize = new ResizeObserver(() => {
    const size = `${stage.clientWidth}x${stage.clientHeight}`
    if (size === observed) return
    observed = size
    measure()
    if (busy) return
    const hunting = tween !== undefined && tween.progress() < 1
    cancelTween()
    rest()
    if (hunting) hunt()
  })

  measure()
  rest()
  observed = `${stage.clientWidth}x${stage.clientHeight}`
  resize.observe(stage)

  return {
    hunt,
    setActive(value) {
      active = value
      if (!value) settle()
    },
    destroy() {
      destroyed = true
      listeners.abort()
      resize.disconnect()
      stopFollow()
      tween?.kill()
      gsap.killTweensOf([state, flash])
    },
  }
}
