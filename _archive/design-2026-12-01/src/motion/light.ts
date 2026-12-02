import gsap from 'gsap'
import { createCork } from './cork.ts'

// Where the lamp rests: up and to the left. Matches --lx and --ly in style.css.
const REST = { x: -0.5, y: -0.8 }

/** One light for the board and the table: CSS shadows and the cork shader both follow it. */
export function setupLight(): () => void {
  const scene = document.querySelector<HTMLElement>('.scene')!
  const canvas = document.querySelector<HTMLCanvasElement>('.cork')!
  const media = gsap.matchMedia()

  // Reduced motion keeps the still, CSS-only lighting.
  media.add('(prefers-reduced-motion: no-preference)', () => {
    const cork = createCork(canvas)
    const light = { ...REST }
    const apply = () => {
      scene.style.setProperty('--lx', light.x.toFixed(3))
      scene.style.setProperty('--ly', light.y.toFixed(3))
      cork?.draw(light.x, light.y)
    }
    apply()

    const listeners = new AbortController()
    if (matchMedia('(hover: hover) and (pointer: fine)').matches) {
      const vars = { duration: 0.8, ease: 'power3.out', onUpdate: apply }
      const toX = gsap.quickTo(light, 'x', vars)
      const toY = gsap.quickTo(light, 'y', vars)
      const move = (x: number, y: number) => {
        toX(x)
        toY(y)
      }
      const rest = () => move(REST.x, REST.y)
      const options = { signal: listeners.signal }

      window.addEventListener(
        'pointermove',
        (event) => move((event.clientX / innerWidth) * 2 - 1, (event.clientY / innerHeight) * 2 - 1),
        options,
      )
      document.documentElement.addEventListener('pointerleave', rest, options)
      window.addEventListener('blur', rest, options)
    }

    return () => {
      listeners.abort()
      gsap.killTweensOf(light)
      cork?.destroy()
      scene.style.removeProperty('--lx')
      scene.style.removeProperty('--ly')
    }
  })

  return () => media.revert()
}
