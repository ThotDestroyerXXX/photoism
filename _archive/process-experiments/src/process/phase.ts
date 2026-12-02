import type { GL } from '../work/gl.ts'
import type { Step } from './steps.ts'

/** Pinned length in screen heights. */
export const LENGTH = 6
/** Screens for the cobalt and the viewfinder to open, and to close at the end. */
const OPENING = 1
const CLOSING = 0.6
const FLOOD_END = OPENING / LENGTH
const DRAIN_START = 1 - CLOSING / LENGTH
/** Half the width of a step change, in steps: each change takes about a sixth of a screen. */
export const WINDOW = 0.08

export interface Phase {
  /** The section arriving, 0 to 1. */
  flood: number
  /** The section leaving, 0 to 1. */
  drain: number
  /** Position through the steps: 0 at the start of the first, 4 at the end of the last. */
  at: number
  /** The step showing, 0 to 3. */
  step: number
  /**
   * The step change under way: from `from` to `from + 1`, `t` 0 to 1 across the
   * boundary. `from` is -1 when no change is running.
   */
  change: { from: number; t: number }
}

export function phase(progress: number, count: number): Phase {
  const flood = Math.min(1, Math.max(0, progress / FLOOD_END))
  const drain = Math.min(1, Math.max(0, (progress - DRAIN_START) / (1 - DRAIN_START)))
  const at = Math.min(1, Math.max(0, (progress - FLOOD_END) / (DRAIN_START - FLOOD_END))) * count
  const boundary = Math.round(at)
  let change = { from: -1, t: 0 }
  if (boundary > 0 && boundary < count && Math.abs(at - boundary) < WINDOW) {
    change = { from: boundary - 1, t: (at - boundary + WINDOW) / (2 * WINDOW) }
  }
  return { flood, drain, at, step: Math.min(count - 1, Math.floor(at)), change }
}

/** What the pointer is doing over the stage, in stage pixels. Shared and updated by the setup. */
export interface PointerState {
  x: number
  y: number
  /** Pixels per second, smoothed. */
  vx: number
  vy: number
  /** False when the pointer is off the stage or a touch has ended. */
  active: boolean
  touch: boolean
}

export interface FrameState {
  phase: Phase
  /** Scroll speed in screen heights per second, smoothed. Positive when scrolling down. */
  velocity: number
  /** Pixels scrolled since the pin started. */
  travel: number
  dt: number
  /** Seconds since the section started. */
  time: number
}

export interface Context {
  root: HTMLElement
  stage: HTMLElement
  /** Where HUD readouts go, over the canvas. */
  hud: HTMLElement
  gl: GL
  steps: Step[]
  pointer: PointerState
  /** Phones and other touch screens: lighter effects. */
  coarse: boolean
}

export interface Scene {
  frame(state: FrameState): void
  resize(): void
  destroy(): void
}
