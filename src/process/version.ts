import type { GL } from '../work/gl.ts'
import type { Phase } from './phase.ts'
import type { Step } from './steps.ts'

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
  dt: number
  /** Seconds since the section started. */
  time: number
}

export interface Context {
  stage: HTMLElement
  /** Where the viewfinder readouts go, over the canvas. */
  hud: HTMLElement
  gl: GL
  steps: Step[]
  pointer: PointerState
  /** Phones and other touch screens: lighter effects. */
  coarse: boolean
}

export interface Version {
  frame(state: FrameState): void
  resize(): void
  destroy(): void
}
