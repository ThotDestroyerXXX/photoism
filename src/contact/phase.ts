import { clamp } from '../work/math.ts'

/** Screens of scroll: the opening, the beats, and a short hold once the form has landed. */
const OPENING = 1
const RUN = 1.6
const HOLD = 0.4

/** Pinned length in screen heights. */
export const PIN_LENGTH = OPENING + RUN + HOLD

export interface Phase {
  /** The opening, 0 to 1, scrubbed by the scroll. */
  open: number
  /** Through the beats, 0 to 1. Versions turn this into beats, which play as timed animations. */
  run: number
  /** True once the scroll is past the beats: the form is in place. */
  landed: boolean
}

export function phase(progress: number): Phase {
  const travel = progress * PIN_LENGTH
  return {
    open: clamp(travel / OPENING),
    run: clamp((travel - OPENING) / RUN),
    landed: travel >= OPENING + RUN,
  }
}

/** The beat the scroll is in, 0 to count - 1, or -1 while the opening is still running. */
export function beatOf(state: Phase, count: number) {
  if (state.open < 1) return -1
  return Math.min(count - 1, Math.floor(state.run * count))
}
