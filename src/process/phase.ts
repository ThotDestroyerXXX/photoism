/** Screens of scroll for the viewfinder to open, for each step, and for the print to leave. */
const OPENING = 1
const STEP = 1.15
const CLOSING = 0.7

/** Pinned length in screen heights. */
export const pinLength = (count: number) => OPENING + STEP * count + CLOSING

export interface Phase {
  /** The viewfinder opening, 0 to 1. */
  open: number
  /** The print leaving at the end, 0 to 1. */
  close: number
  /** Position through the steps: 0 at the start of the first, `count` at the end of the last. */
  at: number
  /** The step the scroll is in. Step changes play as timed animations when this changes. */
  step: number
}

export function phase(progress: number, count: number): Phase {
  const travel = progress * pinLength(count)
  const clamp = (value: number) => Math.min(1, Math.max(0, value))
  const at = clamp((travel - OPENING) / (STEP * count)) * count
  return {
    open: clamp(travel / OPENING),
    close: clamp((travel - OPENING - STEP * count) / CLOSING),
    at,
    step: Math.min(count - 1, Math.floor(at)),
  }
}
