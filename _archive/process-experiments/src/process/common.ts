import gsap from 'gsap'
import { SplitText } from 'gsap/SplitText'
import * as THREE from 'three'
import type { GL } from '../work/gl.ts'
import { clamp, type Box } from '../work/math.ts'
import type { Step } from './steps.ts'

export const COBALT = '#2447e5'
export const PAPER = '#f7f8fa'
export const INK = '#0d0f14'

export const inOut = gsap.parseEase('power3.inOut')
export const easeIn = gsap.parseEase('power3.in')
export const easeOut = gsap.parseEase('power3.out')
export const pad = (n: number, size = 2) => String(n).padStart(size, '0')

/** A quad covering the screen whatever the camera; `vScreen` is 0 to 1, y up. */
export const SCREEN_VERTEX = /* glsl */ `
varying vec2 vScreen;
void main() {
  vScreen = position.xy * 0.5 + 0.5;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`

export function screenQuad(material: THREE.ShaderMaterial) {
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material)
  mesh.frustumCulled = false
  return mesh
}

/** Shared GLSL for the process versions. Positions are CSS pixels from the stage's top left. */
export const PROCESS_GLSL = /* glsl */ `
float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
vec3 hash32(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yxz + 33.33);
  return fract((p3.xxy + p3.yzz) * p3.zyx);
}
float luma(vec3 c) {
  return dot(c, vec3(0.2126, 0.7152, 0.0722));
}
/** Texture uv for a point in a box (0 to 1, y down) seen through a cover window (origin xy, size zw). */
vec2 photoUv(vec4 win, vec2 local) {
  vec2 uv = win.xy + clamp(local, 0.0, 1.0) * win.zw;
  return vec2(uv.x, 1.0 - uv.y);
}
/** Signed distance to a regular n-sided polygon with apothem r, turned by rot. */
float polygon(vec2 p, float r, float n, float rot) {
  float a = atan(p.y, p.x) + rot;
  float seg = 6.2831853 / n;
  return cos(floor(0.5 + a / seg) * seg - a) * length(p) - r;
}
/** Signed distance to a rounded box centred on the origin. */
float box(vec2 p, vec2 halfSize, float radius) {
  vec2 q = abs(p) - halfSize + radius;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - radius;
}
`

export interface Photo {
  texture: THREE.Texture
  width: number
  height: number
  focus: { x: number; y: number }
}

/** A one-pixel texture, shown until a photo arrives. */
export function solidTexture(hex: string) {
  const color = new THREE.Color().setStyle(hex, THREE.LinearSRGBColorSpace)
  const data = new Uint8Array([color.r * 255, color.g * 255, color.b * 255, 255].map(Math.round))
  const texture = new THREE.DataTexture(data, 1, 1)
  texture.needsUpdate = true
  return texture
}

/**
 * The steps' photos as textures. Each starts as a cobalt pixel and is swapped
 * in place when its file arrives, so callers can read the array every frame.
 */
export function loadPhotos(gl: GL, steps: Step[], coarse: boolean) {
  const placeholder = solidTexture(COBALT)
  const photos: Photo[] = steps.map((step) => ({
    texture: placeholder,
    width: step.width,
    height: step.height,
    focus: step.focus,
  }))
  steps.forEach((step, i) => {
    gl.photo(coarse ? step.src : step.large, coarse ? 1280 : 2048)
      .then(({ texture, width, height }) => {
        photos[i].texture = texture
        photos[i].width = width
        photos[i].height = height
      })
      .catch(() => {})
  })
  return { photos, dispose: () => placeholder.dispose() }
}

/**
 * The part of a photo a box shows when the photo covers it, as origin and
 * size in fractions of the photo, kept as close to centred on `centre` as the
 * edges allow. `zoom` above 1 crops in further.
 */
export function coverWindow(
  out: THREE.Vector4,
  box: { width: number; height: number },
  photo: Photo,
  zoom = 1,
  centre = photo.focus,
) {
  const scale = Math.max(box.width / photo.width, box.height / photo.height) * zoom
  const sx = box.width / (photo.width * scale)
  const sy = box.height / (photo.height * scale)
  return out.set(clamp(centre.x - sx / 2, 0, 1 - sx), clamp(centre.y - sy / 2, 0, 1 - sy), sx, sy)
}

/** An element's box in stage pixels. */
export function rectIn(element: HTMLElement, stage: HTMLElement): Box {
  const a = element.getBoundingClientRect()
  const b = stage.getBoundingClientRect()
  return { left: a.left - b.left, top: a.top - b.top, width: a.width, height: a.height }
}

/** A HUD element in the stage, hidden from assistive technology. */
export function hudElement(context: { hud: HTMLElement }, className: string, html = '') {
  const element = document.createElement('div')
  element.className = className
  element.innerHTML = html
  context.hud.append(element)
  return element
}

/** Splits each step name into characters, keeping the unsplit name for assistive technology. */
export function splitNames(steps: Step[]) {
  return steps.map((step) => SplitText.create(step.name, { type: 'words,chars', aria: 'auto' }))
}

/**
 * Shows one step's text at a time with time-based tweens: `enter` brings a step
 * in, `leave` takes one out. Direction is 1 going down the page, -1 going up.
 */
export function stepSwitch(
  steps: Step[],
  enter: (index: number, direction: number) => void,
  leave: (index: number, direction: number) => void,
) {
  let shown = -1
  return {
    get shown() {
      return shown
    },
    show(index: number) {
      if (index === shown) return
      const direction = index > shown ? 1 : -1
      if (shown >= 0) leave(shown, index < 0 ? -direction : direction)
      if (index >= 0) enter(index, shown < 0 ? 1 : direction)
      shown = index
    },
    destroy() {
      steps.forEach(({ element }) => {
        gsap.killTweensOf(element)
        gsap.killTweensOf(element.querySelectorAll('*'))
        gsap.set([element, ...element.querySelectorAll('*')], { clearProps: 'all' })
      })
    },
  }
}

/** Which step's text should show: none while the cobalt is still arriving or leaving. */
export const textStep = (flood: number, drain: number, step: number) =>
  flood >= 0.92 && drain <= 0.08 ? step : -1

/** Lets a white flash fire at most twice a second, whatever the scroll speed. */
export function flashGate(minGap = 500) {
  let last = -Infinity
  return () => {
    const now = performance.now()
    if (now - last < minGap) return false
    last = now
    return true
  }
}
