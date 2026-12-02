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
  /** "Your turn.": always the text people read; some versions draw it on the canvas too. */
  line: HTMLElement
  card: HTMLFormElement
  /** The reading printed beside the section label once the form is in. */
  stamp(text: string): void
}

export interface Landing {
  /** Seconds before the form starts to arrive. */
  delay: number
  /** `rise`: the card rises into place. `fade`: the version moves something into place itself and the card fades in over it. */
  enter: 'rise' | 'fade'
}

export interface ContactVersion {
  /** The surface the form lands on. */
  mood: 'light' | 'dark'
  /** True when the canvas draws "Your turn." and the page text only stays for reading. */
  drawsLine: boolean
  frame(state: FrameState): void
  /** The version's part of the form arriving (on) or leaving (off). Immediate: jump to the end. */
  land(on: boolean, immediate: boolean): Landing
  /** A click or tap on the stage that did not drag, in stage pixels. */
  tap?(x: number, y: number): void
  /** A press-and-drag on the stage: pixel deltas while moving. */
  drag?(dx: number, dy: number, stage: 'start' | 'move' | 'end'): void
  /** The form has handed a request to the mail app. */
  send(): void
  resize(): void
  destroy(): void
}

export type VersionFactory = (context: Context) => ContactVersion
