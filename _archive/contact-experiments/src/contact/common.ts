import gsap from 'gsap'
import * as THREE from 'three'
import { solidTexture } from '../process/common.ts'
import type { GL } from '../work/gl.ts'
import type { Box } from '../work/math.ts'
import { readKeepers, readRoll } from '../work/photos.ts'

export {
  COBALT,
  INK,
  PAPER,
  PROCESS_GLSL,
  SCREEN_VERTEX,
  easeIn,
  easeOut,
  flashGate,
  hudElement,
  inOut,
  pad,
  screenQuad,
} from '../process/common.ts'

/** A photo on the canvas. The texture starts as a flat colour and is swapped in place when the file arrives. */
export interface Picture {
  texture: THREE.Texture
  width: number
  height: number
}

export interface Source {
  src: string
  width: number
  height: number
}

/** The Work section's nine keepers, as 960 px files and as their large files. */
export function keeperSources() {
  const keepers = readKeepers(document.querySelector<HTMLElement>('.work')!)
  return {
    keepers,
    small: keepers.map(({ src, width, height }): Source => ({ src, width, height })),
    large: keepers.map(({ link, width, height }): Source => ({ src: link.getAttribute('href')!, width, height })),
    /** All 27 wall photos, keepers spread among the outtakes. */
    roll: readRoll(keepers).map(({ src, width, height }): Source => ({ src, width, height })),
  }
}

/** Loads photos as textures, one at a time as the files arrive. */
export function loadPictures(gl: GL, sources: Source[], maxSide: number, placeholder = '#c9cdd6') {
  const flat = solidTexture(placeholder)
  const pictures: Picture[] = sources.map(({ width, height }) => ({ texture: flat, width, height }))
  sources.forEach(({ src }, i) => {
    gl.photo(src, maxSide)
      .then(({ texture, width, height }) => {
        pictures[i].texture = texture
        pictures[i].width = width
        pictures[i].height = height
      })
      .catch(() => {})
  })
  return { pictures, dispose: () => flat.dispose() }
}

/**
 * A hard camera kick: a few decaying jolts and a slight push in. Used when a
 * shutter fires, a stop clicks or a strobe goes.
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

interface Type {
  font: string
  size: number
  tracking: number
}

function typeOf(element: HTMLElement): Type {
  const style = getComputedStyle(element)
  const size = parseFloat(style.fontSize)
  return {
    font: `${style.fontStyle} ${style.fontWeight} ${size}px ${style.fontFamily}`,
    size,
    tracking: parseFloat(style.letterSpacing) || 0,
  }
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
 * Text drawn for a shader to read: white or coloured letters on black, in
 * stage pixels. Several words can share one texture in separate channels,
 * because they are drawn with additive blending in pure red, green or blue.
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
      const type = typeOf(element)
      context.font = type.font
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
    /**
     * A word in an element's type, centred on (x, y) by its capitals and
     * shrunk to fit `maxWidth`. Returns its box.
     */
    drawWord(text: string, like: HTMLElement, x: number, y: number, maxWidth: number, color: string) {
      const type = typeOf(like)
      const measure = (size: number) => {
        context.font = type.font.replace(`${type.size}px`, `${size}px`)
        const tracking = (type.tracking / type.size) * size
        const advances = [...text].map((char) => context.measureText(char).width + tracking)
        return { advances, width: advances.reduce((a, b) => a + b, 0) - tracking }
      }
      let size = type.size
      let { advances, width } = measure(size)
      if (width > maxWidth) {
        size *= maxWidth / width
        ;({ advances, width } = measure(size))
      }
      const metrics = context.measureText('H')
      const cap = metrics.actualBoundingBoxAscent
      const baseline = y + cap / 2
      context.fillStyle = color
      let cursor = x - width / 2
      ;[...text].forEach((char, i) => {
        context.fillText(char, cursor, baseline)
        cursor += advances[i]
      })
      return { left: x - width / 2, top: baseline - cap, width, height: cap }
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
