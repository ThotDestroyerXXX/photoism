import gsap from 'gsap'
import { lerp, type Crop, type Point, type Quad } from './math.ts'

export interface Rect {
  left: number
  top: number
  width: number
  height: number
}

export const rectQuad = ({ left, top, width, height }: Rect): Quad => [
  { x: left, y: top },
  { x: left + width, y: top },
  { x: left + width, y: top + height },
  { x: left, y: top + height },
]

/** The largest box of `aspect` that fits inside `rect`, centred. */
export function contain(rect: Rect, aspect: number): Rect {
  const width = Math.min(rect.width, rect.height * aspect)
  const height = width / aspect
  return { left: rect.left + (rect.width - width) / 2, top: rect.top + (rect.height - height) / 2, width, height }
}

/** A CSS matrix3d taking a width × height box (origin top left) onto any four corners. */
function quadMatrix(width: number, height: number, [p0, p1, p2, p3]: Quad) {
  const dx1 = p1.x - p2.x
  const dx2 = p3.x - p2.x
  const dx3 = p0.x - p1.x + p2.x - p3.x
  const dy1 = p1.y - p2.y
  const dy2 = p3.y - p2.y
  const dy3 = p0.y - p1.y + p2.y - p3.y
  const den = dx1 * dy2 - dx2 * dy1 || 1e-6
  const g = (dx3 * dy2 - dx2 * dy3) / den
  const h = (dx1 * dy3 - dx3 * dy1) / den
  const a = p1.x - p0.x + g * p1.x
  const b = p3.x - p0.x + h * p3.x
  const d = p1.y - p0.y + g * p1.y
  const e = p3.y - p0.y + h * p3.y
  const m = [a / width, d / width, 0, g / width, b / height, e / height, 0, h / height, 0, 0, 1, 0, p0.x, p0.y, 0, 1]
  return `matrix3d(${m.map((v) => +v.toFixed(8)).join(',')})`
}

/** Splits a quad into a centre, a turn, and corner offsets in the turned frame, so turns ease as turns. */
function pose(quad: Quad) {
  const center = {
    x: (quad[0].x + quad[1].x + quad[2].x + quad[3].x) / 4,
    y: (quad[0].y + quad[1].y + quad[2].y + quad[3].y) / 4,
  }
  // Top and bottom edges together give a steadier angle on a trapezoid.
  const angle = Math.atan2(quad[1].y - quad[0].y + quad[2].y - quad[3].y, quad[1].x - quad[0].x + quad[2].x - quad[3].x)
  const cos = Math.cos(-angle)
  const sin = Math.sin(-angle)
  const local = quad.map(({ x, y }) => {
    const dx = x - center.x
    const dy = y - center.y
    return { x: dx * cos - dy * sin, y: dx * sin + dy * cos }
  })
  return { center, angle, local }
}

function blend(from: ReturnType<typeof pose>, to: ReturnType<typeof pose>, t: number): Quad {
  let turn = to.angle - from.angle
  turn = Math.atan2(Math.sin(turn), Math.cos(turn))
  const angle = from.angle + turn * t
  const cos = Math.cos(angle)
  const sin = Math.sin(angle)
  const cx = lerp(from.center.x, to.center.x, t)
  const cy = lerp(from.center.y, to.center.y, t)
  return from.local.map((a, i): Point => {
    const x = lerp(a.x, to.local[i].x, t)
    const y = lerp(a.y, to.local[i].y, t)
    return { x: cx + x * cos - y * sin, y: cy + x * sin + y * cos }
  }) as Quad
}

export interface MorphOptions {
  src: string
  /** The full photo's box at the viewer end, which sets the element's base size. */
  base: Rect
  from: Quad
  to: Quad
  fromCrop: Crop
  toCrop: Crop
  backdrop: [number, number]
  duration: number
}

/**
 * A copy of the photo that eases from one quad to another while a near-black
 * backdrop fades, so a photo drawn in 3D can become the viewer's flat image.
 */
export function createMorph() {
  const backdrop = document.createElement('div')
  backdrop.className = 'morph-backdrop'
  const frame = document.createElement('div')
  frame.className = 'morph'
  const image = document.createElement('img')
  image.alt = ''
  image.draggable = false
  frame.append(image)
  for (const element of [backdrop, frame]) element.setAttribute('aria-hidden', 'true')
  const proxy = { t: 0 }

  function place(options: MorphOptions, from: ReturnType<typeof pose>, to: ReturnType<typeof pose>, t: number) {
    const { base } = options
    const quad = blend(from, to, t)
    frame.style.width = `${base.width}px`
    frame.style.height = `${base.height}px`
    frame.style.transform = quadMatrix(base.width, base.height, quad)
    const crop = {
      x: lerp(options.fromCrop.x, options.toCrop.x, t),
      y: lerp(options.fromCrop.y, options.toCrop.y, t),
      w: lerp(options.fromCrop.w, options.toCrop.w, t),
      h: lerp(options.fromCrop.h, options.toCrop.h, t),
    }
    image.style.transform = `translate(${(-crop.x / crop.w) * base.width}px, ${(-crop.y / crop.h) * base.height}px) scale(${1 / crop.w}, ${1 / crop.h})`
    backdrop.style.opacity = String(lerp(options.backdrop[0], options.backdrop[1], t))
  }

  return {
    /** Puts the copy at its start, calls `placed` (it now covers the original), then eases it to its end. */
    async run(options: MorphOptions, placed?: () => void) {
      gsap.killTweensOf(proxy)
      if (image.getAttribute('src') !== options.src) {
        image.src = options.src
        await image.decode().catch(() => {})
      }
      const from = pose(options.from)
      const to = pose(options.to)
      proxy.t = 0
      place(options, from, to, 0)
      document.body.append(backdrop, frame)
      placed?.()
      await new Promise<void>((resolve) => {
        gsap.to(proxy, {
          t: 1,
          duration: options.duration,
          ease: 'expo.inOut',
          onUpdate: () => place(options, from, to, proxy.t),
          onComplete: resolve,
          onInterrupt: resolve,
        })
      })
    },
    remove() {
      gsap.killTweensOf(proxy)
      backdrop.remove()
      frame.remove()
    },
  }
}
