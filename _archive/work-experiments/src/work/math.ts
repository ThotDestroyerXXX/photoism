/** Small geometry and easing helpers, kept free of Three.js so the main bundle stays light. */

export type Point = { x: number; y: number }
/** Four corners in viewport pixels, in the photo's own order: top-left, top-right, bottom-right, bottom-left. */
export type Quad = [Point, Point, Point, Point]
/** The part of a photo that is showing, as fractions of its width and height. */
export type Crop = { x: number; y: number; w: number; h: number }
export const FULL: Crop = { x: 0, y: 0, w: 1, h: 1 }

export const clamp = (value: number, min = 0, max = 1) => Math.min(max, Math.max(min, value))
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t
export const smoothstep = (edge0: number, edge1: number, x: number) => {
  const t = clamp((x - edge0) / (edge1 - edge0))
  return t * t * (3 - 2 * t)
}
/** Frame-rate independent easing toward a target. */
export const approach = (dt: number, ms: number) => 1 - Math.exp(-dt / ms)

export function boundsOf(points: Point[]) {
  const xs = points.map((p) => p.x)
  const ys = points.map((p) => p.y)
  const left = Math.min(...xs)
  const top = Math.min(...ys)
  return { left, top, width: Math.max(...xs) - left, height: Math.max(...ys) - top }
}
export type Box = ReturnType<typeof boundsOf>

/** The visible part of an image of `aspect` that covers a box of `boxAspect`. */
export function coverCrop(aspect: number, boxAspect: number): Crop {
  if (aspect > boxAspect) {
    const w = boxAspect / aspect
    return { x: (1 - w) / 2, y: 0, w, h: 1 }
  }
  const h = aspect / boxAspect
  return { x: 0, y: (1 - h) / 2, w: 1, h }
}
