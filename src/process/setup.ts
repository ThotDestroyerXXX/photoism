import gsap from 'gsap'
import { ScrollTrigger } from 'gsap/ScrollTrigger'
import { approach } from '../work/math.ts'
import { readSteps } from './steps.ts'
import { phase, pinLength } from './phase.ts'
import type { Context, PointerState } from './version.ts'

const LIVE = '(prefers-reduced-motion: no-preference) and (min-height: 360px)'

/** The viewfinder and Three.js, fetched while the loader runs. */
export const preloadProcess = () => Promise.all([import('./viewfinder.ts'), import('../work/gl.ts')])

/**
 * How a shoot goes. Without motion or WebGL: the four steps on cobalt. With
 * them: a pinned full-screen viewfinder where each step plays out and each
 * change acts out the step arriving.
 */
export async function setupProcess(root: HTMLElement) {
  const find = <T extends Element>(selector: string) => root.querySelector<T>(selector)!
  const pin = find<HTMLElement>('.process__pin')
  const stage = find<HTMLElement>('.process__stage')
  const steps = readSteps(root)

  const [{ default: createViewfinder }, { createGL }] = await preloadProcess()
  const media = gsap.matchMedia()

  media.add(LIVE, () => {
    const coarse = matchMedia('(pointer: coarse)').matches
    let gl: ReturnType<typeof createGL>
    try {
      gl = createGL(stage, coarse ? 1.5 : 1.75, 'process__canvas')
    } catch {
      // No WebGL: the steps stay on cobalt.
      return
    }
    root.classList.add('is-live')
    gl.measure()

    const hud = document.createElement('div')
    hud.className = 'process__hud'
    hud.setAttribute('aria-hidden', 'true')
    stage.append(hud)

    const pointer: PointerState = { x: 0, y: 0, vx: 0, vy: 0, active: false, touch: false }
    const context: Context = { stage, hud, gl, steps, pointer, coarse }
    const version = createViewfinder(context)
    const local = new AbortController()
    const { signal } = local

    const trigger = ScrollTrigger.create({
      trigger: pin,
      pin,
      start: 'top top',
      end: () => `+=${pinLength(steps.length) * innerHeight}`,
      invalidateOnRefresh: true,
      anticipatePin: 1,
    })

    // Pointer and touch, in stage pixels. Sideways drags drive the effect; vertical swipes scroll.
    let lastMove = 0
    function track(event: PointerEvent) {
      const rect = stage.getBoundingClientRect()
      const x = event.clientX - rect.left
      const y = event.clientY - rect.top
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
    stage.addEventListener('pointermove', track, { signal })
    stage.addEventListener('pointerdown', track, { signal })
    stage.addEventListener('pointerleave', release, { signal })
    stage.addEventListener('pointercancel', release, { signal })
    stage.addEventListener(
      'pointerup',
      (event) => {
        if (event.pointerType !== 'mouse') release()
      },
      { signal },
    )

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

      version.frame({ phase: phase(trigger.progress, steps.length), velocity, dt, time })
    }
    gsap.ticker.add(tick)

    const resize = new ResizeObserver(() => {
      if (gl.measure()) version.resize()
    })
    resize.observe(stage)

    // A lost context cannot be trusted to come back whole: fall back to the static steps.
    gl.canvas.addEventListener(
      'webglcontextlost',
      () => {
        media.revert()
        ScrollTrigger.refresh()
      },
      { signal },
    )

    return () => {
      local.abort()
      gsap.ticker.remove(tick)
      watch.disconnect()
      resize.disconnect()
      trigger.kill()
      version.destroy()
      hud.remove()
      gl.dispose()
      root.classList.remove('is-live')
    }
  })

  return () => media.revert()
}
