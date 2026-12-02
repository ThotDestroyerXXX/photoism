import type { GL } from './gl.ts'
import type { Box, Crop, Quad } from './math.ts'
import type { Frame, Keeper } from './photos.ts'

export interface ScrollState {
  /** 0 when the section's top meets the bottom of the screen, 1 when it reaches the top. */
  entry: number
  /** Through the pinned stretch, 0 to 1. */
  progress: number
  /** Pixels scrolled since the pin started; negative before it. */
  travel: number
}

export interface Context {
  stage: HTMLElement
  gl: GL
  keepers: Keeper[]
  roll: Frame[]
  /** Phones and other touch screens: lighter effects. */
  coarse: boolean
  /** The keeper the labels describe, or -1 for none. */
  setCurrent(index: number): void
}

export interface Variant {
  /** Pinned scroll length, in screen heights. */
  length: number
  /** How far the section has moved to its own colours, 0 to 1. */
  mood(state: ScrollState): number
  scroll(state: ScrollState): void
  /** Where in the pin keeper `index` is shown, or null when the pin does not decide it. */
  progressFor(index: number): number | null
  /** Brings a keeper into its main pose. Immediate also skips easing, for the morph back. */
  reveal(index: number, immediate: boolean): void
  /**
   * The keeper under a stage point, and what the cursor does there: lock its
   * corners onto the keeper, stay a small free mark, or give way to a loupe.
   */
  pointer(x: number, y: number): { keeper: number; mode: 'lock' | 'free' | 'loupe' }
  /** Pointer left the stage, or a touch began. */
  leave(): void
  /** What a click at a stage point does: open a keeper, bring one forward, or nothing. */
  click(x: number, y: number): { keeper: number; open: boolean } | null
  /** Optional settle before opening, such as flattening a lens. */
  prepareOpen?(index: number): Promise<void>
  quad(index: number): Quad | null
  crop(index: number): Crop
  bounds(index: number): Box | null
  /** Hides a keeper while its copy morphs; -1 shows all. */
  hide(index: number): void
  frame(dt: number): void
  resize(): void
  destroy(): void
}

export type VariantFactory = (context: Context) => Variant
