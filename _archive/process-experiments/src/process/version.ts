import type { GL } from '../work/gl.ts'
import type { Step } from './steps.ts'

/** Pinned length in screen heights: half a screen of cobalt in, 1.25 per step, half a screen out. */
export const LENGTH = 6
const FLOOD_END = 0.5 / LENGTH
const DRAIN_START = 1 - 0.5 / LENGTH
/** Half the width of a step change, in steps. Transitions run across each boundary. */
export const WINDOW = 0.16

export interface Phase {
  /** Cobalt arriving, 0 to 1. */
  flood: number
  /** Cobalt leaving, 0 to 1. */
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
  /** How settled the current step is: 0 just after a change, 1 halfway to the next. */
  settle: number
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
  const step = Math.min(count - 1, Math.floor(at))
  // 0 at the end of the incoming change (or the step's start), 1 by the middle of the step.
  const into = at - step - (step > 0 ? WINDOW : 0)
  const settle = Math.min(1, Math.max(0, into / (0.5 - (step > 0 ? WINDOW : 0))))
  return { flood, drain, at, step, change, settle }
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
  /** Seconds since the version started. */
  time: number
}

export interface Context {
  root: HTMLElement
  stage: HTMLElement
  /** An empty box whose rect is where the photo goes. Versions may ignore it. */
  plate: HTMLElement
  /** Where HUD readouts go, over the canvas. */
  hud: HTMLElement
  gl: GL
  steps: Step[]
  pointer: PointerState
  /** Phones and other touch screens: lighter effects. */
  coarse: boolean
  /** How far the text has turned from ink (on paper) to white (on cobalt), 0 to 1. */
  setInk(value: number): void
}

export interface Version {
  frame(state: FrameState): void
  resize(): void
  destroy(): void
}

export type VersionFactory = (context: Context) => Version
