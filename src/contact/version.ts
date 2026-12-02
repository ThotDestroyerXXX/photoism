import type { PointerState } from '../process/version.ts'
import type { GL } from '../work/gl.ts'
import type { Phase } from './phase.ts'

export type { PointerState }

export interface FrameState {
  phase: Phase
  /** Scroll speed in screen heights per second, smoothed. Positive when scrolling down. */
  velocity: number
  dt: number
  /** Seconds since the section started. */
  time: number
}

export interface Context {
  root: HTMLElement
  stage: HTMLElement
  /** Where readouts go, over the canvas. */
  hud: HTMLElement
  gl: GL
  pointer: PointerState
  /** Phones and other touch screens: lighter effects. */
  coarse: boolean
  /** "Your turn.": always the text people read; the light painting draws it on the canvas too. */
  line: HTMLElement
  card: HTMLFormElement
  /** The reading printed beside the section label once the form is in. */
  stamp(text: string): void
}

export interface Landing {
  /** Seconds before the form starts to arrive. */
  delay: number
}

export interface ContactVersion {
  /** The surface the form lands on. */
  mood: 'light' | 'dark'
  /** True when the canvas draws "Your turn." and the page text only stays for reading. */
  drawsLine: boolean
  frame(state: FrameState): void
  /** The version's part of the form arriving (on) or leaving (off). Immediate: jump to the end. */
  land(on: boolean, immediate: boolean): Landing
  /** The form has handed a request to the mail app. */
  send(): void
  resize(): void
  destroy(): void
}
