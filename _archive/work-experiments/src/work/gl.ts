import * as THREE from 'three'
import type { Point } from './math.ts'

export * from './math.ts'

/**
 * A colour for shader uniforms. Shaders here write sRGB values straight to the
 * screen, so the hex is kept as written instead of being converted to linear.
 */
export const rawColor = (hex: string) => new THREE.Color().setStyle(hex, THREE.LinearSRGBColorSpace)

export interface PhotoTexture {
  texture: THREE.Texture
  width: number
  height: number
}

export interface GL {
  renderer: THREE.WebGLRenderer
  canvas: HTMLCanvasElement
  /** Stage size in CSS pixels. */
  width: number
  height: number
  /** Re-reads the stage size. True when it changed. */
  measure(): boolean
  /** The stage's position in the viewport. */
  origin(): Point
  photo(src: string, maxSide: number): Promise<PhotoTexture>
  text(text: string, font: string, color: string): { texture: THREE.Texture; width: number; height: number }
  dispose(): void
}

/** One renderer on a canvas filling the stage. Throws when WebGL is unavailable. */
export function createGL(stage: HTMLElement, maxRatio: number): GL {
  const canvas = document.createElement('canvas')
  canvas.className = 'work__canvas'
  canvas.setAttribute('aria-hidden', 'true')
  const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, powerPreference: 'high-performance' })
  renderer.setClearColor(0x000000, 0)
  stage.prepend(canvas)

  const owned = new Set<THREE.Texture>()
  const anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy())
  let disposed = false

  const gl: GL = {
    renderer,
    canvas,
    width: 0,
    height: 0,
    measure() {
      const width = stage.clientWidth
      const height = stage.clientHeight
      const ratio = Math.min(devicePixelRatio || 1, maxRatio)
      if (width === gl.width && height === gl.height && renderer.getPixelRatio() === ratio) return false
      gl.width = width
      gl.height = height
      renderer.setPixelRatio(ratio)
      renderer.setSize(width, height, false)
      return true
    },
    origin() {
      const rect = stage.getBoundingClientRect()
      return { x: rect.left, y: rect.top }
    },
    async photo(src, maxSide) {
      const image = new Image()
      image.decoding = 'async'
      image.src = src
      await image.decode()
      if (disposed) throw new Error('disposed')
      const { naturalWidth: width, naturalHeight: height } = image
      const scale = Math.min(1, maxSide / Math.max(width, height))
      let source: HTMLImageElement | HTMLCanvasElement = image
      if (scale < 1) {
        source = document.createElement('canvas')
        source.width = Math.round(width * scale)
        source.height = Math.round(height * scale)
        source.getContext('2d')!.drawImage(image, 0, 0, source.width, source.height)
      }
      const texture = new THREE.Texture(source)
      texture.minFilter = THREE.LinearMipmapLinearFilter
      texture.anisotropy = anisotropy
      texture.needsUpdate = true
      owned.add(texture)
      // Upload now, one photo at a time, rather than all at once on the first frame.
      renderer.initTexture(texture)
      return { texture, width, height }
    },
    text(text, font, color) {
      const ratio = 2
      const canvas = document.createElement('canvas')
      const context = canvas.getContext('2d')!
      context.font = font
      const metrics = context.measureText(text)
      const size = parseFloat(font.match(/(\d+(?:\.\d+)?)px/)?.[1] ?? '16')
      const width = Math.ceil(metrics.width) + 4
      const height = Math.ceil(size * 1.3)
      canvas.width = width * ratio
      canvas.height = height * ratio
      context.scale(ratio, ratio)
      context.font = font
      context.fillStyle = color
      context.textBaseline = 'middle'
      context.fillText(text, 2, height / 2)
      const texture = new THREE.CanvasTexture(canvas)
      texture.minFilter = THREE.LinearMipmapLinearFilter
      texture.anisotropy = anisotropy
      owned.add(texture)
      return { texture, width, height }
    },
    dispose() {
      disposed = true
      owned.forEach((texture) => texture.dispose())
      renderer.dispose()
      canvas.remove()
    },
  }
  gl.measure()
  return gl
}

/**
 * Shared GLSL. `soften` takes twelve taps on a golden-angle disc, spread along
 * a motion vector too, so one loop does lens blur and motion blur.
 *
 * Mip level comes from gradients taken up front (scaled by 2^bias), because
 * derivatives inside branches and loops are undefined on some GPUs.
 * Call these outside any branch that differs between neighbouring pixels.
 */
export const GLSL = /* glsl */ `
vec3 soften(sampler2D map, vec2 uv, vec2 disc, vec2 motion, float bias) {
  float spread = exp2(bias);
  vec2 gx = dFdx(uv) * spread;
  vec2 gy = dFdy(uv) * spread;
  vec3 result;
  if (max(max(abs(disc.x), abs(disc.y)), max(abs(motion.x), abs(motion.y))) < 0.0004) {
    result = textureGrad(map, uv, gx, gy).rgb;
  } else {
    vec3 sum = vec3(0.0);
    for (int i = 0; i < 12; i++) {
      float f = float(i);
      float r = sqrt((f + 0.5) / 12.0);
      float a = f * 2.39996323;
      vec2 offset = vec2(cos(a), sin(a)) * r * disc + motion * (f / 11.0 - 0.5);
      sum += textureGrad(map, uv + offset, gx, gy).rgb;
    }
    result = sum / 12.0;
  }
  return result;
}

/** Splits red and blue apart along \`shift\` (in uv), as a cheap lens fringe. */
vec3 fringe(sampler2D map, vec3 color, vec2 uv, vec2 shift, float bias) {
  float spread = exp2(bias + 0.5);
  vec2 gx = dFdx(uv) * spread;
  vec2 gy = dFdy(uv) * spread;
  if (abs(shift.x) + abs(shift.y) < 0.0002) return color;
  float r = textureGrad(map, uv + shift, gx, gy).r;
  float b = textureGrad(map, uv - shift, gx, gy).b;
  return vec3(mix(color.r, r, 0.85), color.g, mix(color.b, b, 0.85));
}

/** Coverage of a rounded rectangle filling the uv square, with corners of radius px. */
float rounded(vec2 uv, vec2 size, float radius) {
  vec2 p = (uv - 0.5) * size;
  vec2 q = abs(p) - size * 0.5 + radius;
  float d = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - radius;
  float aa = max(fwidth(d), 0.0001);
  return 1.0 - smoothstep(-aa, aa, d);
}

vec3 desaturate(vec3 color, float amount) {
  float grey = dot(color, vec3(0.2126, 0.7152, 0.0722));
  return mix(color, vec3(grey), amount);
}
`
