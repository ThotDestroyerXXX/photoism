import gsap from 'gsap'
import * as THREE from 'three'
import type { GL } from '../work/gl.ts'
import type { Box } from '../work/math.ts'

export { COBALT, PAPER, PROCESS_GLSL, SCREEN_VERTEX, flashGate, hudElement, pad, screenQuad } from '../process/common.ts'

/**
 * A hard camera kick: a few decaying jolts and a slight push in. Used when a
 * light arrives or the shutter closes.
 */
export function kick(target: HTMLElement, strength = 10, duration = 0.42) {
  gsap.killTweensOf(target, 'x,y,scale,rotation')
  const timeline = gsap.timeline()
  const jolts = 6
  for (let i = 0; i < jolts; i++) {
    const k = strength * (1 - i / jolts)
    timeline.to(target, {
      x: (Math.random() - 0.5) * 2 * k,
      y: (Math.random() - 0.5) * 2 * k,
      rotation: (Math.random() - 0.5) * k * 0.05,
      scale: 1 + k * 0.0025,
      duration: duration / (jolts + 1),
      ease: 'power1.inOut',
    })
  }
  timeline.to(target, { x: 0, y: 0, rotation: 0, scale: 1, duration: duration / (jolts + 1), ease: 'power2.out' })
  return timeline
}

/** The canvas font matching an element's computed type. */
function fontOf(element: HTMLElement) {
  const style = getComputedStyle(element)
  return `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`
}

function grow(box: Box | null, left: number, top: number, width: number, height: number): Box {
  if (!box) return { left, top, width, height }
  const right = Math.max(box.left + box.width, left + width)
  const bottom = Math.max(box.top + box.height, top + height)
  const l = Math.min(box.left, left)
  const t = Math.min(box.top, top)
  return { left: l, top: t, width: right - l, height: bottom - t }
}

/**
 * Text drawn for a shader to read: white letters on black, in stage pixels,
 * each one exactly where the page laid it out.
 */
export function createTextMask(gl: GL, stage: HTMLElement) {
  const canvas = document.createElement('canvas')
  const context = canvas.getContext('2d')!
  const texture = new THREE.CanvasTexture(canvas)
  texture.minFilter = THREE.LinearMipmapLinearFilter
  texture.generateMipmaps = true

  return {
    texture,
    /** Clears to black at the stage's size and pixel ratio. */
    begin() {
      const ratio = Math.min(gl.renderer.getPixelRatio(), 1.5)
      canvas.width = Math.max(2, Math.round(gl.width * ratio))
      canvas.height = Math.max(2, Math.round(gl.height * ratio))
      context.setTransform(ratio, 0, 0, ratio, 0, 0)
      context.globalCompositeOperation = 'source-over'
      context.fillStyle = '#000'
      context.fillRect(0, 0, gl.width, gl.height)
      context.globalCompositeOperation = 'lighter'
      context.textBaseline = 'alphabetic'
    },
    /**
     * An element's text, each character exactly where the page laid it out,
     * so the drawing sits under the real (transparent) text. Returns its box.
     */
    drawElement(element: HTMLElement, color: string) {
      context.font = fontOf(element)
      context.fillStyle = color
      const ascent = context.measureText('Hg').fontBoundingBoxAscent
      // The pin, not the stage: the stage may be mid-kick.
      const origin = (stage.parentElement ?? stage).getBoundingClientRect()
      const range = document.createRange()
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
      let box: Box | null = null
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const text = node.textContent ?? ''
        for (let i = 0; i < text.length; i++) {
          if (!text[i].trim()) continue
          range.setStart(node, i)
          range.setEnd(node, i + 1)
          const rect = range.getClientRects()[0]
          if (!rect) continue
          const left = rect.left - origin.left
          const top = rect.top - origin.top
          context.fillText(text[i], left, top + ascent)
          box = grow(box, left, top, rect.width, rect.height)
        }
      }
      return box ?? { left: 0, top: 0, width: 0, height: 0 }
    },
    commit() {
      texture.needsUpdate = true
    },
    dispose() {
      texture.dispose()
      canvas.width = canvas.height = 1
    },
  }
}

export type TextMask = ReturnType<typeof createTextMask>

/** An element's box in stage pixels, measured against the pin so a kick does not skew it. */
export function boxIn(element: Element, stage: HTMLElement): Box {
  const a = element.getBoundingClientRect()
  const b = (stage.parentElement ?? stage).getBoundingClientRect()
  return { left: a.left - b.left, top: a.top - b.top, width: a.width, height: a.height }
}

/** A hint for the stage's one interaction, worded for the pointer in use. */
export function hint(mouse: string, touch: string, coarse: boolean) {
  return coarse ? touch : mouse
}
