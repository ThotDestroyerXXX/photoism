import gsap from 'gsap'
import { Draggable } from 'gsap/Draggable'

const STEP = 24
const ARROWS: Record<string, [number, number]> = {
  ArrowLeft: [-STEP, 0],
  ArrowRight: [STEP, 0],
  ArrowUp: [0, -STEP],
  ArrowDown: [0, STEP],
}

/** Dragging, arrow-key movement, tap to lift, and a pointer-driven swing from the pin. */
export function setupPrints(): () => void {
  const hero = document.querySelector<HTMLElement>('.board__inner')!
  const handles = gsap.utils.toArray<HTMLElement>('.print__drag')
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')
  const listeners = new AbortController()
  const { signal } = listeners
  let topLayer = 20

  const raise = (handle: HTMLElement) => {
    handle.closest<HTMLElement>('.print')!.style.setProperty('--z', String(++topLayer))
  }
  const setActive = (active?: HTMLElement) => {
    handles.forEach((handle) => handle.classList.toggle('is-active', handle === active))
  }

  const draggables = handles.map((handle) => {
    handle.tabIndex = 0
    handle.setAttribute('role', 'group')
    handle.setAttribute('aria-label', `Movable photo by ${handle.dataset.name}`)
    handle.setAttribute('aria-describedby', 'print-help')

    const [draggable] = Draggable.create(handle, {
      type: 'x,y',
      bounds: hero,
      inertia: !reducedMotion.matches,
      edgeResistance: 0.8,
      zIndexBoost: false,
      onPress: () => raise(handle),
      onDragStart: () => {
        setActive()
        handle.classList.add('is-held')
      },
      onDragEnd: () => handle.classList.remove('is-held'),
      // Touch has no hover, so a tap lifts the photo.
      onClick(this: Draggable) {
        const event = this.pointerEvent as PointerEvent
        if (event.type.startsWith('touch') || event.pointerType === 'touch') {
          setActive(handle.classList.contains('is-active') ? undefined : handle)
        }
      },
    })

    handle.addEventListener('focus', () => raise(handle), { signal })
    handle.addEventListener(
      'keydown',
      (event) => {
        const move = ARROWS[event.key]
        if (!move) return
        event.preventDefault()
        gsap.set(handle, { x: `+=${move[0]}`, y: `+=${move[1]}` })
        draggable.update(true)
      },
      { signal },
    )
    return draggable
  })

  document.addEventListener(
    'pointerdown',
    (event) => {
      if (!(event.target as Element).closest('.print__drag')) setActive()
    },
    { signal },
  )
  // Once the board starts to move away, its photos stay put.
  document.addEventListener(
    'board-active',
    (event) => {
      const active = (event as CustomEvent<boolean>).detail
      if (!active) setActive()
      draggables.forEach((draggable) => (active ? draggable.enable() : draggable.disable()))
    },
    { signal },
  )
  window.addEventListener('resize', () => draggables.forEach((draggable) => draggable.applyBounds(hero)), { signal })

  const media = gsap.matchMedia()
  media.add('(prefers-reduced-motion: no-preference) and (hover: hover) and (pointer: fine)', () => {
    const swings = gsap.utils.toArray<HTMLElement>('.print__swing').map((element) => ({
      depth: Number(element.dataset.depth),
      rotate: gsap.quickTo(element, 'rotation', { duration: 1.1, ease: 'power3.out' }),
    }))
    const swing = (x: number) => swings.forEach((item) => item.rotate(x * item.depth * 9))
    const rest = () => swing(0)
    const pointer = new AbortController()
    const options = { signal: pointer.signal }

    window.addEventListener(
      'pointermove',
      (event) => {
        // Hold still while the pointer is on a print, so it can be read and grabbed.
        if ((event.target as Element).closest('.print__drag') || draggables.some((d) => d.isPressed)) return
        swing(event.clientX / innerWidth - 0.5)
      },
      options,
    )
    document.documentElement.addEventListener('pointerleave', rest, options)
    window.addEventListener('blur', rest, options)
    document.addEventListener('visibilitychange', rest, options)

    return () => pointer.abort()
  })

  return () => {
    listeners.abort()
    media.revert()
    draggables.forEach((draggable) => draggable.kill())
  }
}
