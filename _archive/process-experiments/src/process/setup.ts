import gsap from 'gsap'
import { ScrollTrigger } from 'gsap/ScrollTrigger'
import { SplitText } from 'gsap/SplitText'
import { approach } from '../work/math.ts'
import { readSteps } from './steps.ts'
import { LENGTH, phase, type Context, type PointerState, type VersionFactory } from './version.ts'

const LIVE = '(prefers-reduced-motion: no-preference) and (min-height: 360px)'

/** The four experiments, each in its own chunk. Picked with `?process=`. */
const VERSIONS = {
  dials: () => import('./dials.ts'),
  zoom: () => import('./zoom.ts'),
  curtains: () => import('./curtains.ts'),
  slit: () => import('./slit.ts'),
} satisfies Record<string, () => Promise<{ default: VersionFactory }>>
type Name = keyof typeof VERSIONS

function chosen(): Name {
  const asked = new URLSearchParams(location.search).get('process')
  return asked && asked in VERSIONS ? (asked as Name) : 'dials'
}

/** The chosen version's code and Three.js, fetched while the loader runs. */
export const preloadProcess = () => Promise.all([VERSIONS[chosen()](), import('../work/gl.ts')])

/**
 * How a shoot goes. Without motion or WebGL: the four steps on cobalt. With
 * them: a pinned stretch where cobalt floods in, the steps play out in the
 * chosen version, and the cobalt drains away before the footer.
 */
export async function setupProcess(root: HTMLElement) {
  const find = <T extends Element>(selector: string) => root.querySelector<T>(selector)!
  const name = chosen()
  const pin = find<HTMLElement>('.process__pin')
  const stage = find<HTMLElement>('.process__stage')
  const plate = find<HTMLElement>('.process__plate')
  const count = find<HTMLElement>('.process__count')
  const steps = readSteps(root)
  const pad = (n: number) => String(n).padStart(2, '0')

  root.dataset.version = name
  root.querySelectorAll<HTMLAnchorElement>('.process__versions a').forEach((link) => {
    if (new URL(link.href).searchParams.get('process') === name) link.setAttribute('aria-current', 'page')
  })

  const [{ default: factory }, { createGL }] = await preloadProcess()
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
    let ink = -1
    const context: Context = {
      root,
      stage,
      plate,
      hud,
      gl,
      steps,
      pointer,
      coarse,
      setInk(value) {
        const rounded = Math.round(value * 50) / 50
        if (rounded === ink) return
        ink = rounded
        root.style.setProperty('--flood', String(rounded))
      },
    }
    const version = factory(context)
    const local = new AbortController()
    const { signal } = local

    const trigger = ScrollTrigger.create({
      trigger: pin,
      pin,
      start: 'top top',
      end: () => `+=${LENGTH * innerHeight}`,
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
    let shownCount = ''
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

      const current = phase(trigger.progress, steps.length)
      const label = `${pad(current.step + 1)} / ${pad(steps.length)}`
      if (label !== shownCount) {
        shownCount = label
        count.textContent = label
      }
      version.frame({ phase: current, velocity, travel, dt, time })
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

    const split = SplitText.create(find<HTMLElement>('h2'), { type: 'words', mask: 'words', aria: 'auto' })
    gsap.from(split.words, {
      yPercent: 105,
      duration: 0.6,
      stagger: 0.07,
      ease: 'expo.out',
      scrollTrigger: { trigger: root, start: 'top 70%', once: true },
      onComplete: () => split.revert(),
    })

    return () => {
      local.abort()
      gsap.ticker.remove(tick)
      watch.disconnect()
      resize.disconnect()
      split.revert()
      trigger.kill()
      version.destroy()
      hud.remove()
      gl.dispose()
      root.classList.remove('is-live')
      root.style.removeProperty('--flood')
    }
  })

  return () => media.revert()
}
