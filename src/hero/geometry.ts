export interface Point {
  x: number
  y: number
}

export interface Size {
  width: number
  height: number
}

export const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max)

/**
 * Where a point of a photo lands inside a box that shows it with
 * `object-fit: cover`, then scales it by `zoom` around the box centre.
 */
export function coverPoint(box: Size, image: Size, position: Point, focus: Point, zoom: number): Point {
  const scale = Math.max(box.width / image.width, box.height / image.height)
  const width = image.width * scale
  const height = image.height * scale
  const x = (box.width - width) * position.x + width * focus.x
  const y = (box.height - height) * position.y + height * focus.y
  return {
    x: box.width / 2 + (x - box.width / 2) * zoom,
    y: box.height / 2 + (y - box.height / 2) * zoom,
  }
}

/** Keeps a square of side `side` inside the box, at least `gap` from each edge. */
export function keepInside(point: Point, side: number, box: Size, gap = 14): Point {
  const half = side / 2 + gap
  return {
    x: clamp(point.x, half, Math.max(half, box.width - half)),
    y: clamp(point.y, half, Math.max(half, box.height - half)),
  }
}
