import gsap from 'gsap'
import * as THREE from 'three'
import { GLSL, approach, boundsOf, clamp, rawColor, smoothstep, type GL } from './gl.ts'
import type { Box, Point, Quad } from './math.ts'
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

export interface Wall {
  /** Pinned scroll length, in screen heights. */
  length: number
  /** How far the section has moved to its own colours, 0 to 1. */
  mood(state: ScrollState): number
  scroll(state: ScrollState): void
  /** Glides a keeper to the centre. Immediate also flattens the lens, for the flight back from the viewer. */
  reveal(index: number, immediate: boolean): void
  /** How far the wall has run vertically, in pixels. The edge print runs with it. */
  run(): number
  /** The keeper under a stage point, or -1. It lifts while hovered. */
  pointer(x: number, y: number): number
  /** Pointer left the stage, or a touch began. */
  leave(): void
  /** The keeper a click at a stage point opens, or -1. */
  click(x: number, y: number): number
  /** Flattens the lens and centres the keeper before it flies to the viewer. */
  prepareOpen(index: number): Promise<void>
  quad(index: number): Quad | null
  bounds(index: number): Box | null
  /** Hides a keeper while its copy is in flight; -1 shows all. */
  hide(index: number): void
  frame(dt: number): void
  resize(): void
  destroy(): void
}

/** Copies drawn per photo at most: the wall wraps, and a strong lens shows more of it. */
const COPIES = 6

/**
 * Tiles are laid out flat; the vertex shader moves each vertex where a wide
 * lens would show it. `src = out * (1 + k * (|out| / halfDiagonal)^2)`, solved
 * for `out` with a few Newton steps. Positions are CSS pixels, y up, from the centre.
 */
const vertexShader = /* glsl */ `
uniform vec2 uView;
uniform vec2 uCenter;
uniform vec2 uSize;
uniform float uK;
uniform float uLift;
varying vec2 vUv;
varying vec2 vOut;
varying float vRadius;
void main() {
  vUv = uv;
  float halfDiagonal = length(uView) * 0.5;
  vec2 src = uCenter + position.xy * uSize * uLift;
  float rs = length(src) / halfDiagonal;
  float r = rs;
  for (int i = 0; i < 5; i++) {
    r -= (r + uK * r * r * r - rs) / (1.0 + 3.0 * uK * r * r);
  }
  vec2 o = rs > 0.0 ? src * (r / rs) : src;
  vOut = o;
  vRadius = r;
  gl_Position = vec4(o / (uView * 0.5), 0.0, 1.0);
}`

const fragmentShader = /* glsl */ `
uniform sampler2D uMap;
uniform vec2 uSize;
uniform float uLift;
uniform float uKeeper;
uniform float uShow;
uniform float uEdgeBlur;
uniform float uFringe;
uniform vec2 uMotion;
uniform vec3 uPaper;
uniform vec2 uView;
uniform float uRebate;
varying vec2 vUv;
varying vec2 vOut;
varying float vRadius;
${GLSL}
void main() {
  vec2 size = uSize * uLift;
  float edge = smoothstep(0.32, 1.05, vRadius);
  float blur = edge * uEdgeBlur;
  float bias = blur * 2.0;
  vec3 color = soften(uMap, vUv, blur * 14.0 / size, uMotion / size, bias);
  vec2 radial = length(vOut) > 0.0 ? normalize(vOut) : vec2(0.0);
  color = fringe(uMap, color, vUv, radial * uFringe * edge / size, bias);
  // Outtakes recede: grey, lifted toward the paper.
  vec3 muted = mix(vec3(dot(color, vec3(0.2126, 0.7152, 0.0722))), uPaper, 0.42);
  color = mix(muted, color, uKeeper);
  // The rebate: photos dissolve into paper along the left and right edges, so the
  // edge print always has a light ground and stays legible.
  float side = uView.x * 0.5 - abs(vOut.x);
  float rebate = mix(0.06, 1.0, smoothstep(uRebate * 0.3, uRebate, side));
  gl_FragColor = vec4(color, rounded(vUv, size, 7.0) * uShow * rebate);
}`

interface Tile {
  /** Index into the roll. */
  frame: number
  keeper: number
  aspect: number
  column: number
  /** Top left on the wall, y down. */
  x: number
  y: number
  w: number
  h: number
  materials: THREE.ShaderMaterial[]
  meshes: THREE.Mesh[]
  ready: boolean
  lift: number
}

/**
 * Wide-angle wall: every photo on an endless wall seen through a wide lens.
 * Scrolling drifts it diagonally, dragging steers, speed bends the lens harder.
 */
export default function createWall({ stage, gl, keepers, roll, coarse, setCurrent }: Context): Wall {
  const scene = new THREE.Scene()
  const camera = new THREE.Camera()
  const geometry = new THREE.PlaneGeometry(1, 1, 24, 24)
  const shared = {
    uView: { value: new THREE.Vector2(1, 1) },
    uK: { value: 0.3 },
    uEdgeBlur: { value: 0.5 },
    uFringe: { value: 1.5 },
    uMotion: { value: new THREE.Vector2() },
    uPaper: { value: rawColor('#f3f4f7') },
    /** Width of the paper margin along the side edges, in pixels. */
    uRebate: { value: 64 },
  }

  const base = new THREE.ShaderMaterial({
    uniforms: {
      ...shared,
      uMap: { value: null },
      uCenter: { value: new THREE.Vector2() },
      uSize: { value: new THREE.Vector2(1, 1) },
      uLift: { value: 1 },
      uKeeper: { value: 0 },
      uShow: { value: 0 },
    },
    vertexShader,
    fragmentShader,
    transparent: true,
    depthTest: false,
    depthWrite: false,
  })

  const tiles: Tile[] = roll.map((frame, i) => {
    const materials = Array.from({ length: COPIES }, () => {
      const material = base.clone()
      // clone() copies uniforms; point the shared ones back at the shared objects.
      Object.assign(material.uniforms, shared)
      material.uniforms.uKeeper.value = frame.keeper >= 0 ? 1 : 0
      return material
    })
    const meshes = materials.map((material) => {
      const mesh = new THREE.Mesh(geometry, material)
      mesh.frustumCulled = false
      mesh.visible = false
      // Keepers draw over outtakes when a lens squeeze makes neighbours touch.
      mesh.renderOrder = frame.keeper >= 0 ? 1 : 0
      scene.add(mesh)
      return mesh
    })
    return {
      frame: i,
      keeper: frame.keeper,
      aspect: frame.width / frame.height,
      column: 0,
      x: 0,
      y: 0,
      w: 1,
      h: 1,
      materials,
      meshes,
      ready: false,
      lift: 1,
    }
  })
  const keeperTile = keepers.map((_, i) => tiles.find((tile) => tile.keeper === i)!)


  // Layout, in CSS pixels.
  let W = 1
  let H = 1
  let half = 1
  let wallWidth = 1
  /** Each column's repeat period, in pixels. */
  let columnHeights: number[] = []
  let kBase = 0.3

  function layout() {
    W = gl.width
    H = gl.height
    half = Math.hypot(W, H) / 2
    shared.uView.value.set(W, H)
    shared.uRebate.value = clamp(W * 0.05, 42, 76)
    const narrow = W < 720
    const columns = narrow ? 3 : 6
    const columnWidth = narrow ? W * 0.5 : clamp(W * 0.24, 220, 440)
    const gutter = Math.round(columnWidth * 0.08)
    wallWidth = columns * (columnWidth + gutter)
    // Staggered column tops so the wall never reads as a grid.
    const starts = Array.from({ length: columns }, (_, j) => ((j * 0.37) % 1) * columnWidth * 0.8)
    const heights = [...starts]
    for (const tile of tiles) {
      let column = 0
      for (let j = 1; j < columns; j++) if (heights[j] < heights[column]) column = j
      tile.column = column
      tile.w = columnWidth
      tile.h = columnWidth / tile.aspect
      tile.x = column * (columnWidth + gutter) + gutter / 2
      tile.y = heights[column]
      heights[column] += tile.h + gutter
      tile.materials.forEach((material) => material.uniforms.uSize.value.set(tile.w, tile.h))
    }
    // Each column repeats on its own: its period is its content, without the staggered start.
    columnHeights = heights.map((height, j) => height - starts[j])
    kBase = coarse ? 0.22 : 0.3
    dirty = true
  }

  const wrap = (value: number, period: number) => ((((value + period / 2) % period) + period) % period) - period / 2

  /** Where a tile's copies sit relative to the view centre, in source pixels, y down. */
  function copies(tile: Tile) {
    const period = columnHeights[tile.column]
    const rx = wrap(tile.x + tile.w / 2 - camera2.x, wallWidth)
    const ry = wrap(tile.y + tile.h / 2 - camera2.y, period)
    const reachX = (W / 2) * (1 + k) + tile.w / 2
    const reachY = (H / 2) * (1 + k) + tile.h / 2
    const found: Point[] = []
    for (const ox of [0, -wallWidth, wallWidth]) {
      for (const oy of [0, -period, period]) {
        const x = rx + ox
        const y = ry + oy
        if (Math.abs(x) < reachX && Math.abs(y) < reachY) found.push({ x, y })
      }
    }
    // Nearest first, so a cap only ever drops copies squeezed into the rim.
    return found.sort((a, b) => Math.hypot(a.x, a.y) - Math.hypot(b.x, b.y)).slice(0, COPIES)
  }

  /** The copy of a tile nearest a source point (default: the centre). */
  function nearestCopy(tile: Tile, to: Point = { x: 0, y: 0 }) {
    let best: Point | undefined
    for (const copy of copies(tile)) {
      if (!best || Math.hypot(copy.x - to.x, copy.y - to.y) < Math.hypot(best.x - to.x, best.y - to.y)) best = copy
    }
    return best
  }

  /** Lens maps: source (flat wall) to output (screen) and back, both from the centre, y down. */
  function toSource(x: number, y: number): Point {
    const scale = 1 + k * ((x * x + y * y) / (half * half))
    return { x: x * scale, y: y * scale }
  }
  function toOutput(x: number, y: number): Point {
    const rs = Math.hypot(x, y) / half
    let r = rs
    for (let i = 0; i < 6; i++) r -= (r + k * r * r * r - rs) / (1 + 3 * k * r * r)
    const scale = rs > 0 ? r / rs : 1
    return { x: x * scale, y: y * scale }
  }

  function tileQuad(tile: Tile, copy: Point): Quad {
    const origin = gl.origin()
    const w = (tile.w * tile.lift) / 2
    const h = (tile.h * tile.lift) / 2
    const corner = (dx: number, dy: number) => {
      const o = toOutput(copy.x + dx, copy.y + dy)
      return { x: origin.x + W / 2 + o.x, y: origin.y + H / 2 + o.y }
    }
    return [corner(-w, -h), corner(w, -h), corner(w, h), corner(-w, h)]
  }

  /** The tile under a stage point, and which copy of it. */
  function pick(x: number, y: number) {
    const src = toSource(x - W / 2, y - H / 2)
    for (const tile of tiles) {
      if (!tile.ready) continue
      for (const copy of copies(tile)) {
        if (Math.abs(src.x - copy.x) <= (tile.w * tile.lift) / 2 && Math.abs(src.y - copy.y) <= (tile.h * tile.lift) / 2) {
          return { tile, copy }
        }
      }
    }
    return undefined
  }

  // Motion state. The camera is the wall point under the centre of the view.
  const camera2 = { x: 0, y: 0 }
  const drift = { x: 0, y: 0 }
  const drag = { x: 0, y: 0 }
  const coast = { x: 0, y: 0 }
  const velocity = { x: 0, y: 0 }
  const lens = { flat: 0 }
  let k = 1.8
  let entryK = 1.8
  let speed = 0
  let hovered = -1
  /** The pointer in source pixels, to pick which copy of a hovered keeper to frame. */
  let pointerAt: Point | undefined
  let hidden = -1
  let current = -2
  let dirty = true
  let dragging: { id: number; x: number; y: number; t: number; touch: boolean } | undefined

  // Dragging: free on a mouse; sideways only on touch so vertical swipes still scroll the page.
  const listeners = new AbortController()
  const { signal } = listeners
  stage.addEventListener(
    'pointerdown',
    (event) => {
      if (!event.isPrimary || event.button > 0) return
      gsap.killTweensOf(drag)
      dragging = { id: event.pointerId, x: event.clientX, y: event.clientY, t: performance.now(), touch: event.pointerType !== 'mouse' }
      coast.x = coast.y = 0
      if (!dragging.touch) stage.setPointerCapture(event.pointerId)
      stage.classList.add('is-dragging')
    },
    { signal },
  )
  stage.addEventListener(
    'pointermove',
    (event) => {
      if (!dragging || dragging.id !== event.pointerId) return
      const now = performance.now()
      const dx = event.clientX - dragging.x
      const dy = dragging.touch ? 0 : event.clientY - dragging.y
      const dt = Math.max(1, now - dragging.t)
      drag.x -= dx
      drag.y -= dy
      coast.x = coast.x * 0.6 + (-dx / dt) * 0.4
      coast.y = coast.y * 0.6 + (-dy / dt) * 0.4
      dragging.x = event.clientX
      dragging.y = event.clientY
      dragging.t = now
    },
    { signal },
  )
  const release = (event: PointerEvent) => {
    if (!dragging || dragging.id !== event.pointerId) return
    if (performance.now() - dragging.t > 80) coast.x = coast.y = 0
    dragging = undefined
    stage.classList.remove('is-dragging')
  }
  stage.addEventListener('pointerup', release, { signal })
  stage.addEventListener('pointercancel', release, { signal })

  function scroll({ entry, travel }: ScrollState) {
    drift.x = travel * 0.32
    drift.y = travel * 0.72
    entryK = 1.8 * (1 - smoothstep(0.15, 1, entry))
  }

  function frame(dt: number) {
    if (!dragging && dt > 0) {
      drag.x += coast.x * dt
      drag.y += coast.y * dt
      const fade = Math.exp(-dt / 320)
      coast.x *= fade
      coast.y *= fade
      if (Math.abs(coast.x) + Math.abs(coast.y) < 0.002) coast.x = coast.y = 0
    }
    const wantX = drift.x + drag.x
    const wantY = drift.y + drag.y
    const before = { ...camera2 }
    const ease = dragging ? approach(dt, 40) : approach(dt, 90)
    camera2.x += (wantX - camera2.x) * ease
    camera2.y += (wantY - camera2.y) * ease
    const vx = dt > 0 ? (camera2.x - before.x) / dt : 0
    const vy = dt > 0 ? (camera2.y - before.y) / dt : 0
    const follow = approach(dt, 80)
    velocity.x += (vx - velocity.x) * follow
    velocity.y += (vy - velocity.y) * follow
    speed = Math.hypot(velocity.x, velocity.y)
    const rush = smoothstep(0.2, 4, speed)

    const lastK = k
    k = (kBase + entryK + rush * 0.45) * (1 - lens.flat)
    shared.uK.value = k
    shared.uEdgeBlur.value = (0.5 + rush * 0.7) * (1 - lens.flat)
    shared.uFringe.value = (1.5 + rush * 9) * (1 - lens.flat)
    // Smear along the travel, y flipped for the shader.
    shared.uMotion.value.set(velocity.x * 22, -velocity.y * 22)

    let changed =
      Math.abs(camera2.x - before.x) + Math.abs(camera2.y - before.y) > 0.02 ||
      rush > 0.001 ||
      Math.abs(k - lastK) > 0.0002 ||
      dirty
    let nearest = -1
    let nearestDistance = Infinity
    for (const tile of tiles) {
      const lift = tile.keeper >= 0 && tile.keeper === hovered ? 1.04 : 1
      const nextLift = dt === 0 ? lift : tile.lift + (lift - tile.lift) * approach(dt, 90)
      if (Math.abs(nextLift - tile.lift) > 0.0002) changed = true
      tile.lift = Math.abs(nextLift - lift) < 0.0002 ? lift : nextLift
      const found = tile.ready ? copies(tile) : []
      tile.meshes.forEach((mesh, c) => {
        const copy = found[c]
        mesh.visible = !!copy && (tile.keeper < 0 || tile.keeper !== hidden)
        if (!copy) return
        const uniforms = tile.materials[c].uniforms
        uniforms.uCenter.value.set(copy.x, -copy.y)
        uniforms.uLift.value = tile.lift
        const show = dt === 0 ? 1 : Math.min(1, uniforms.uShow.value + dt / 400)
        if (show !== uniforms.uShow.value) changed = true
        uniforms.uShow.value = show
        if (tile.keeper >= 0) {
          const distance = Math.hypot(copy.x, copy.y)
          if (distance < nearestDistance) {
            nearestDistance = distance
            nearest = tile.keeper
          }
        }
      })
    }

    const next = hovered >= 0 ? hovered : nearest
    if (next !== current) {
      current = next
      setCurrent(next)
    }
    if (changed || dt === 0) {
      gl.renderer.render(scene, camera)
      dirty = false
    }
  }

  /** Glides the wall so a keeper's nearest copy sits in the centre. */
  function centreOn(index: number, duration: number) {
    const copy = nearestCopy(keeperTile[index])
    if (!copy) return Promise.resolve()
    gsap.killTweensOf(drag)
    coast.x = coast.y = 0
    // The copy is measured from where the camera is now; the drag that puts it there
    // is relative to the drift, so take out any lag between the two.
    const to = { x: camera2.x + copy.x - drift.x, y: camera2.y + copy.y - drift.y }
    if (duration === 0) {
      Object.assign(drag, to)
      camera2.x = drift.x + drag.x
      camera2.y = drift.y + drag.y
      velocity.x = velocity.y = 0
      return Promise.resolve()
    }
    return new Promise<void>((resolve) => {
      gsap.to(drag, { ...to, duration, ease: 'expo.inOut', onComplete: resolve, onInterrupt: resolve })
    })
  }

  let alive = true
  const keeperSide = coarse ? 1000 : 1440
  const outtakeSide = coarse ? 520 : 720
  tiles.forEach((tile) => {
    const frame = roll[tile.frame]
    gl.photo(frame.src, tile.keeper >= 0 ? keeperSide : outtakeSide)
      .then(({ texture }) => {
        if (!alive) return
        tile.materials.forEach((material) => (material.uniforms.uMap.value = texture))
        tile.ready = true
        dirty = true
      })
      .catch(() => {})
  })

  layout()

  return {
    length: 5,
    mood: ({ entry, progress }) => smoothstep(0.3, 0.95, entry) * (1 - smoothstep(0.94, 1, progress)),
    scroll,
    run: () => camera2.y,
    reveal(index, immediate) {
      void centreOn(index, immediate ? 0 : 0.9)
      if (immediate) {
        gsap.killTweensOf(lens)
        lens.flat = 1
        dirty = true
      }
    },
    pointer(x, y) {
      pointerAt = toSource(x - W / 2, y - H / 2)
      const hit = pick(x, y)
      hovered = hit && hit.tile.keeper >= 0 ? hit.tile.keeper : -1
      return hovered
    },
    leave() {
      hovered = -1
      pointerAt = undefined
    },
    click(x, y) {
      const hit = pick(x, y)
      return hit && hit.tile.keeper >= 0 ? hit.tile.keeper : -1
    },
    async prepareOpen(index) {
      hovered = -1
      gsap.killTweensOf(lens)
      await Promise.all([centreOn(index, 0.55), gsap.to(lens, { flat: 1, duration: 0.55, ease: 'power2.inOut' }).then()])
    },
    quad(index) {
      const tile = keeperTile[index]
      const copy = tile.ready ? nearestCopy(tile) : undefined
      return copy ? tileQuad(tile, copy) : null
    },
    bounds(index) {
      const tile = keeperTile[index]
      if (!tile.ready) return null
      const under = index === hovered && pointerAt ? pointerAt : { x: 0, y: 0 }
      const copy = nearestCopy(tile, under)
      return copy ? boundsOf(tileQuad(tile, copy)) : null
    },
    hide(index) {
      hidden = index
      // Back from the viewer: let the lens bend again.
      if (index < 0 && lens.flat > 0) gsap.to(lens, { flat: 0, duration: 0.9, ease: 'power2.inOut', delay: 0.1 })
      dirty = true
    },
    frame,
    resize: layout,
    destroy() {
      alive = false
      listeners.abort()
      gsap.killTweensOf([drag, lens])
      stage.classList.remove('is-dragging')
      geometry.dispose()
      base.dispose()
      tiles.forEach(({ materials }) => materials.forEach((material) => material.dispose()))
    },
  }
}
