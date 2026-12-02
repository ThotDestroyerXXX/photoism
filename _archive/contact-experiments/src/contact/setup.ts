import gsap from 'gsap'
import { ScrollTrigger } from 'gsap/ScrollTrigger'
import { scrollToY } from '../motion/scroll.ts'
import { approach } from '../work/math.ts'
import { setupBooking } from './booking.ts'
import { PIN_LENGTH, phase } from './phase.ts'
import type { ContactVersion, Context, PointerState, VersionFactory } from './version.ts'

const LIVE = '(prefers-reduced-motion: no-preference) and (min-height: 360px)'

/** The four experiments, each in its own chunk. Picked with `?contact=`. */
const VERSIONS = {
  bulb: () => import('./bulb.ts'),
  iris: () => import('./iris.ts'),
  timer: () => import('./timer.ts'),
  strobe: () => import('./strobe.ts'),
} satisfies Record<string, () => Promise<{ default: VersionFactory }>>
type Name = keyof typeof VERSIONS

function chosen(): Name {
  const asked = new URLSearchParams(location.search).get('contact')
  return asked && asked in VERSIONS ? (asked as Name) : 'bulb'
}

/** The chosen version's code and Three.js, fetched while the loader runs. */
export const preloadContact = () => Promise.all([VERSIONS[chosen()](), import('../work/gl.ts')])

/** Set while the live version runs: takes the page to the landed form. */
let jump: ((smooth: boolean) => void) | null = null

/** Shows the booking form: the landed form when the motion runs, the section otherwise. */
export function showBooking(smooth = false) {
  if (jump) jump(smooth)
  else document.querySelector('#contact')?.scrollIntoView()
}

/**
 * Book a shoot. Without motion or WebGL: the label, the line and the form on
 * paper. With them: a pinned stage where the chosen version plays for about
 * three screens and ends by landing the form, then the page lets go.
 */
export async function setupContact(root: HTMLElement) {
  const find = <T extends Element>(selector: string) => root.querySelector<T>(selector)!
  const pin = find<HTMLElement>('.contact__pin')
  const stage = find<HTMLElement>('.contact__stage')
  const head = find<HTMLElement>('.contact__head')
  const line = find<HTMLElement>('.contact__line')
  const card = find<HTMLFormElement>('.booking')
  const alt = find<HTMLElement>('.contact__alt')

  let version: ContactVersion | undefined
  const stopBooking = setupBooking(root, () => version?.send())

  const [{ default: createVersion }, { createGL }] = await preloadContact()
  const media = gsap.matchMedia()

  media.add(LIVE, () => {
    const coarse = matchMedia('(pointer: coarse)').matches
    let gl: ReturnType<typeof createGL>
    try {
      gl = createGL(stage, coarse ? 1.5 : 1.75, 'contact__canvas')
    } catch {
      // No WebGL: the section stays as it is.
      return
    }
    root.classList.add('is-live')
    gl.measure()

    const hud = document.createElement('div')
    hud.className = 'contact__hud'
    hud.setAttribute('aria-hidden', 'true')
    stage.append(hud)
    const stamp = document.createElement('p')
    stamp.className = 'contact__stamp'
    stamp.setAttribute('aria-hidden', 'true')
    head.append(stamp)

    const pointer: PointerState = { x: 0, y: 0, vx: 0, vy: 0, active: false, touch: false }
    const context: Context = {
      root,
      stage,
      hud,
      gl,
      pointer,
      coarse,
      line,
      card,
      stamp: (text) => (stamp.textContent = text),
    }
    const live = createVersion(context)
    version = live
    root.classList.toggle('is-dark', live.mood === 'dark')
    root.classList.toggle('draws-line', live.drawsLine)
    if (matchMedia('(hover: hover) and (pointer: fine)').matches) root.classList.add('has-cursor')

    const local = new AbortController()
    const { signal } = local

    const trigger = ScrollTrigger.create({
      trigger: pin,
      pin,
      start: 'top top',
      end: () => `+=${PIN_LENGTH * innerHeight}`,
      invalidateOnRefresh: true,
      anticipatePin: 1,
    })

    // The form, the label and the address arrive together at the end.
    const fields = [...card.children] as HTMLElement[]
    const arriving = [head, alt, card]
    gsap.set(arriving, { opacity: 0 })
    let landed = false
    let landing: gsap.core.Timeline | undefined
    function land(on: boolean, immediate = false) {
      if (on === landed) return
      landed = on
      root.classList.toggle('is-landed', on)
      landing?.kill()
      const { delay, enter } = live.land(on, immediate)
      if (immediate) {
        gsap.set(arriving, { opacity: on ? 1 : 0, y: 0, clipPath: 'none' })
        gsap.set(fields, { opacity: 1, y: 0 })
        return
      }
      landing = gsap.timeline()
      if (on) {
        if (enter === 'rise') {
          landing.fromTo(
            card,
            { opacity: 1, y: 120, clipPath: 'inset(100% 0% 0% 0% round 14px)' },
            { y: 0, clipPath: 'inset(0% 0% 0% 0% round 14px)', duration: 0.85, ease: 'expo.out' },
            delay,
          )
        } else {
          landing.fromTo(card, { opacity: 0, y: 0, clipPath: 'none' }, { opacity: 1, duration: 0.3, ease: 'power2.out' }, delay)
        }
        landing.fromTo(
          fields,
          { opacity: 0, y: 22 },
          { opacity: 1, y: 0, duration: 0.55, stagger: 0.06, ease: 'power3.out' },
          delay + 0.12,
        )
        landing.fromTo(
          [head, alt],
          { opacity: 0, y: 14 },
          { opacity: 1, y: 0, duration: 0.6, stagger: 0.08, ease: 'power3.out' },
          delay + 0.2,
        )
      } else {
        landing.to(arriving, { opacity: 0, y: 30, duration: 0.28, ease: 'power2.in' })
      }
    }

    /** Takes the page to the end of the pin, where the form has landed. */
    function goToForm(smooth: boolean) {
      if (smooth) {
        scrollToY(trigger.end, false)
        return
      }
      scrollToY(trigger.end, true)
      ScrollTrigger.update()
      land(true, true)
    }
    jump = goToForm

    // Keyboard focus arriving before the form has landed goes straight to the landed form.
    // Wait a frame so the browser's own focus scroll comes first.
    pin.addEventListener(
      'focusin',
      () => {
        if (!landed) requestAnimationFrame(() => goToForm(false))
      },
      { signal },
    )
    // The menu's Contact link travels to the landed form, not the top of the pin.
    addEventListener(
      'click',
      (event) => {
        const link = (event.target as Element | null)?.closest?.('a[href="#contact"]')
        if (!link || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
        event.preventDefault()
        event.stopPropagation()
        history.replaceState(null, '', '#contact')
        goToForm(true)
      },
      { capture: true, signal },
    )

    // Pointer and touch, in stage pixels. Sideways drags drive the effect; vertical swipes scroll.
    const toStage = (event: PointerEvent) => {
      const rect = pin.getBoundingClientRect()
      return { x: event.clientX - rect.left, y: event.clientY - rect.top }
    }
    let lastMove = 0
    function track(event: PointerEvent) {
      const { x, y } = toStage(event)
      const gap = event.timeStamp - lastMove
      if (pointer.active && gap > 0 && gap < 120) {
        const k = approach(gap, 40)
        pointer.vx += (((x - pointer.x) / gap) * 1000 - pointer.vx) * k
        pointer.vy += (((y - pointer.y) / gap) * 1000 - pointer.vy) * k
      }
      lastMove = event.timeStamp
      pointer.x = x
      pointer.y = y
      pointer.active = true
      pointer.touch = event.pointerType !== 'mouse'
    }
    const release = () => {
      pointer.active = false
    }

    let press: { x: number; y: number; lastX: number; lastY: number; id: number; dragging: boolean } | undefined
    const onForm = (event: Event) => (event.target as Element).closest('.booking, .contact__alt') !== null
    pin.addEventListener(
      'pointerdown',
      (event) => {
        track(event)
        if (!event.isPrimary || event.button > 0 || (landed && onForm(event))) return
        const { x, y } = toStage(event)
        press = { x, y, lastX: x, lastY: y, id: event.pointerId, dragging: false }
      },
      { signal },
    )
    pin.addEventListener(
      'pointermove',
      (event) => {
        track(event)
        if (!press || press.id !== event.pointerId) return
        const { x, y } = toStage(event)
        if (!press.dragging && Math.hypot(x - press.x, y - press.y) > 6) {
          press.dragging = true
          live.drag?.(0, 0, 'start')
        }
        if (press.dragging) live.drag?.(x - press.lastX, y - press.lastY, 'move')
        press.lastX = x
        press.lastY = y
      },
      { signal },
    )
    pin.addEventListener(
      'pointerup',
      (event) => {
        if (press && press.id === event.pointerId) {
          if (press.dragging) live.drag?.(0, 0, 'end')
          else live.tap?.(press.x, press.y)
        }
        press = undefined
        if (event.pointerType !== 'mouse') release()
      },
      { signal },
    )
    const cancel = () => {
      if (press?.dragging) live.drag?.(0, 0, 'end')
      press = undefined
      release()
    }
    pin.addEventListener('pointercancel', cancel, { signal })
    pin.addEventListener('pointerleave', cancel, { signal })

    // Draw only while the section is on screen and the tab is showing.
    let onScreen = false
    const watch = new IntersectionObserver(([entry]) => (onScreen = entry.isIntersecting), { rootMargin: '10% 0px' })
    watch.observe(root)
    let velocity = 0
    let last: number | undefined
    let time = 0
    const tick = (_time: number, delta: number) => {
      if (!onScreen || document.hidden) {
        last = undefined
        return
      }
      const dt = Math.min(delta, 64)
      time += dt / 1000
      const travel = scrollY - trigger.start
      if (last !== undefined) {
        const raw = (travel - last) / innerHeight / (dt / 1000)
        velocity += (raw - velocity) * approach(dt, 110)
      }
      last = travel
      const decay = 1 - approach(dt, 90)
      pointer.vx *= decay
      pointer.vy *= decay

      const state = phase(trigger.progress)
      if (state.landed !== landed) land(state.landed)
      live.frame({ phase: state, velocity, dt, time })
    }
    gsap.ticker.add(tick)

    const resize = new ResizeObserver(() => {
      if (gl.measure()) live.resize()
    })
    resize.observe(stage)
    // The line's letters are measured, so a late font change means drawing it again.
    const refont = () => live.resize()
    document.fonts.addEventListener('loadingdone', refont, { signal })

    // A lost context cannot be trusted to come back whole: fall back to the static section.
    gl.canvas.addEventListener(
      'webglcontextlost',
      () => {
        media.revert()
        ScrollTrigger.refresh()
      },
      { signal },
    )

    // Arriving with the page already past the pin (a reload further down): the form is in.
    if (phase(trigger.progress).landed) land(true, true)

    return () => {
      local.abort()
      gsap.ticker.remove(tick)
      watch.disconnect()
      resize.disconnect()
      trigger.kill()
      landing?.kill()
      live.destroy()
      hud.remove()
      stamp.remove()
      gl.dispose()
      gsap.killTweensOf(stage)
      gsap.set([...arriving, ...fields, stage, line], { clearProps: 'all' })
      root.classList.remove('is-live', 'is-dark', 'draws-line', 'is-landed', 'has-cursor')
      jump = null
      version = undefined
    }
  })

  return () => {
    media.revert()
    stopBooking()
  }
}
