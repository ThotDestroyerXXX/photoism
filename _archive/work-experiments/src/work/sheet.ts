import gsap from 'gsap'
import * as THREE from 'three'
import { GLSL, approach, boundsOf, clamp, coverCrop, rawColor, smoothstep, type Crop, type Point, type Quad } from './gl.ts'
import type { Context, ScrollState, Variant } from './variant.ts'

// The roll, in millimetres: 35 mm film, 36 × 24 frames, 38 mm apart, seven to a strip.
const FRAME_W = 36
const FRAME_H = 24
const PITCH = 38
const STRIP_H = 35
const STRIP_GAP = 7
const PER_STRIP = 7
const LEADER = 7
const STRIP_L = PER_STRIP * PITCH + LEADER * 2
const MARGIN = 6
const FOV = 30
const TEXT_MM = 0.032

// The scroll script, as shares of the pin.
const TILT = [0, 0.1]
const MARK = 0.12
const DIVE = 0.24
const FIRST = 0.31
const STEP = 0.06
const BACK = 0.82

const stripShader = /* glsl */ `
uniform vec2 uSize;
uniform vec2 uMotion;
uniform vec3 uFilm;
uniform vec3 uLight;
uniform float uShow;
varying vec2 vUv;
${GLSL}
float perforation(vec2 p) {
  float pitch = 4.75;
  float u = p.x - pitch * (floor(p.x / pitch) + 0.5);
  float v = abs(p.y) - (uSize.y * 0.5 - 2.9);
  vec2 q = abs(vec2(u, v)) - vec2(1.35, 0.95) + 0.45;
  float d = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - 0.45;
  float aa = max(fwidth(d), 0.0001);
  return 1.0 - smoothstep(-aa, aa, d);
}
void main() {
  vec2 p = (vUv - 0.5) * uSize;
  float light = 0.0;
  for (int i = 0; i < 6; i++) light += perforation(p + uMotion * (float(i) / 5.0 - 0.5));
  light /= 6.0;
  vec3 color = mix(uFilm, uLight, light);
  gl_FragColor = vec4(color, rounded(vUv, uSize, 0.7) * uShow);
}`

const frameShader = /* glsl */ `
uniform sampler2D uMap;
uniform vec2 uSize;
uniform float uMargin;
uniform vec4 uCrop;
uniform float uMark;
uniform float uHot;
uniform float uGrey;
uniform float uShow;
uniform vec2 uMotion;
uniform vec3 uCorner;
varying vec2 vUv;
${GLSL}
float box(vec2 p, vec2 lo, vec2 hi) {
  vec2 q = abs(p - (lo + hi) * 0.5) - (hi - lo) * 0.5;
  float d = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0);
  float aa = max(fwidth(d), 0.0001);
  return 1.0 - smoothstep(-aa, aa, d);
}
void main() {
  vec2 p = (vUv - 0.5) * (uSize + 2.0 * uMargin);
  vec2 halfSize = uSize * 0.5;

  // Focus corners close in from wide to tight as the frame is marked.
  float gap = mix(4.6, 1.1, uMark);
  float arm = mix(2.6, 4.4, uMark);
  float thick = 0.55 + uHot * 0.3;
  vec2 q = abs(p);
  vec2 c = halfSize + gap;
  float corner = max(box(q, vec2(c.x - arm, c.y - thick), c), box(q, vec2(c.x - thick, c.y - arm), c));
  corner *= clamp(uMark * 1.6, 0.0, 1.0) * uShow;

  // Sampled everywhere (also in the margin, clamped) so derivatives stay defined.
  float inside = box(p, -halfSize, halfSize);
  vec2 uv = uCrop.xy + clamp(p / uSize + 0.5, 0.0, 1.0) * uCrop.zw;
  vec3 color = soften(uMap, uv, vec2(0.0), uMotion, min(length(uMotion) * 60.0, 3.0));
  // Outtakes go flat and grey once the keepers are chosen.
  color = mix(color, desaturate(color, 1.0) * 0.5 + 0.16, uGrey);
  vec4 result = vec4(color, inside * uShow);
  result = mix(result, vec4(uCorner, 1.0), corner);
  if (result.a < 0.003) discard;
  gl_FragColor = result;
}`

const textShader = /* glsl */ `
uniform sampler2D uMap;
uniform vec3 uColor;
uniform float uShow;
varying vec2 vUv;
void main() {
  gl_FragColor = vec4(uColor, texture2D(uMap, vUv).a * uShow * 0.82);
}`

/** The loupe: the magnified view, squeezed a little at the rim, with a fringe and a dark ring. */
const loupeShader = /* glsl */ `
uniform sampler2D uMap;
uniform float uRadius;
uniform float uOuter;
uniform float uOn;
uniform vec3 uTable;
varying vec2 vUv;
vec4 lens(vec2 uv) {
  vec4 view = texture2D(uMap, uv);
  return vec4(view.rgb + uTable * (1.0 - view.a), 1.0);
}
void main() {
  vec2 p = (vUv - 0.5) * 2.0 * uOuter;
  float d = length(p);
  float aa = max(fwidth(d), 0.0001);
  float inner = d / uRadius;
  vec2 dir = p / uRadius;
  float squeeze = 1.0 - 0.16 * inner * inner;
  vec2 uv = 0.5 + dir * 0.5 * squeeze;
  vec2 spread = dir * 0.012 * inner * inner;
  vec4 glass = vec4(lens(uv + spread).r, lens(uv).g, lens(uv - spread).b, 1.0);
  glass.rgb *= 1.0 - 0.12 * smoothstep(0.75, 1.0, inner);
  float body = 1.0 - smoothstep(uRadius - aa, uRadius + aa, d);
  float ring = (1.0 - smoothstep(uRadius + 2.0 - aa, uRadius + 2.0 + aa, d)) * (1.0 - body);
  float shadow = (1.0 - smoothstep(uRadius + 2.0, uOuter, d)) * (1.0 - body - ring) * 0.16;
  vec4 color = glass * body + vec4(0.05, 0.06, 0.08, 1.0) * ring + vec4(0.0, 0.0, 0.0, 1.0) * shadow;
  gl_FragColor = color * uOn;
}`

const plainVertex = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`

interface Cell {
  /** Index into the roll, or -1 for the unexposed last frame. */
  frame: number
  keeper: number
  mesh?: THREE.Mesh
  material?: THREE.ShaderMaterial
  /** The photo's own width and height on the film, upright. */
  w: number
  h: number
  crop: Crop
  /** Turn from the cell to the photo's upright: a quarter turn for portraits. */
  turn: number
  ready: boolean
}

/** Draws each label once into a shared atlas: frame numbers and the edge print. */
function makeAtlas(labels: string[]) {
  const font = "500 40px 'Geist Mono Variable', ui-monospace, monospace"
  const canvas = document.createElement('canvas')
  canvas.width = 1024
  canvas.height = 1024
  const context = canvas.getContext('2d')!
  context.font = font
  context.fillStyle = '#fff'
  context.textBaseline = 'middle'
  const rects = new Map<string, { x: number; y: number; w: number; h: number }>()
  let x = 4
  let y = 4
  const rowHeight = 56
  for (const label of labels) {
    if (rects.has(label)) continue
    const w = Math.ceil(context.measureText(label).width) + 8
    if (x + w > canvas.width) {
      x = 4
      y += rowHeight + 4
    }
    context.fillText(label, x + 4, y + rowHeight / 2)
    rects.set(label, { x, y, w, h: rowHeight })
    x += w + 4
  }
  const texture = new THREE.CanvasTexture(canvas)
  texture.minFilter = THREE.LinearMipmapLinearFilter
  return { texture, rects, size: canvas.width }
}

/**
 * Contact sheet: the whole roll on a light table. It tilts back, a loupe looks
 * it over, the nine keepers get their corners, then the camera dives into each
 * keeper in turn and pulls back out.
 */
export default function createSheet({ gl, keepers, roll, coarse, setCurrent }: Context): Variant {
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(FOV, 1, 1, 5000)
  const loupeCamera = new THREE.PerspectiveCamera(FOV, 1, 1, 5000)
  const overlay = new THREE.Scene()
  const flat = new THREE.OrthographicCamera(-1, 1, 1, -1, -10, 10)
  const raycaster = new THREE.Raycaster()
  const strips: { group: THREE.Group; material: THREE.ShaderMaterial; text: THREE.ShaderMaterial; slide: number }[] = []
  const film = rawColor('#101115')
  const light = rawColor('#fbfcff')
  const cornerColor = rawColor('#4f6dff')

  // The cells, in shooting order; the last stays unexposed.
  const cells: Cell[] = Array.from({ length: PER_STRIP * Math.ceil(roll.length / PER_STRIP) }, (_, i) => {
    const frame = roll[i]
    if (!frame) return { frame: -1, keeper: -1, w: FRAME_W, h: FRAME_H, crop: { x: 0, y: 0, w: 1, h: 1 }, turn: 0, ready: false }
    const portrait = frame.width < frame.height
    const w = portrait ? FRAME_H : FRAME_W
    const h = portrait ? FRAME_W : FRAME_H
    return { frame: i, keeper: frame.keeper, w, h, crop: coverCrop(frame.width / frame.height, w / h), turn: portrait ? Math.PI / 2 : 0, ready: false }
  })
  const keeperCells = keepers.map((_, i) => cells.find((cell) => cell.keeper === i)!)
  const stripCount = cells.length / PER_STRIP

  const labels: string[] = ['PHOTOISM 400']
  cells.forEach((_, i) => labels.push(`${i + 1} ▸`, `${i + 1}A`))
  const atlas = makeAtlas(labels)

  const stripGeometry = new THREE.PlaneGeometry(STRIP_L, STRIP_H)
  const frameGeometries = new Map<string, THREE.PlaneGeometry>()
  const frameGeometry = (w: number, h: number) => {
    const key = `${w}x${h}`
    if (!frameGeometries.has(key)) frameGeometries.set(key, new THREE.PlaneGeometry(w + MARGIN * 2, h + MARGIN * 2))
    return frameGeometries.get(key)!
  }

  for (let s = 0; s < stripCount; s++) {
    const group = new THREE.Group()
    const material = new THREE.ShaderMaterial({
      uniforms: {
        uSize: { value: new THREE.Vector2(STRIP_L, STRIP_H) },
        uMotion: { value: new THREE.Vector2() },
        uFilm: { value: film },
        uLight: { value: light },
        uShow: { value: 0 },
      },
      vertexShader: plainVertex,
      fragmentShader: stripShader,
      transparent: true,
      depthTest: false,
      depthWrite: false,
    })
    const base = new THREE.Mesh(stripGeometry, material)
    base.renderOrder = 0
    group.add(base)

    // Edge print: one mesh of quads per strip, cut from the atlas.
    const positions: number[] = []
    const uvs: number[] = []
    const indices: number[] = []
    const place = (label: string, x: number, y: number) => {
      const rect = atlas.rects.get(label)!
      const w = rect.w * TEXT_MM
      const h = rect.h * TEXT_MM
      const u0 = rect.x / atlas.size
      const u1 = (rect.x + rect.w) / atlas.size
      const v0 = 1 - (rect.y + rect.h) / atlas.size
      const v1 = 1 - rect.y / atlas.size
      const at = positions.length / 3
      positions.push(x - w / 2, y - h / 2, 0, x + w / 2, y - h / 2, 0, x + w / 2, y + h / 2, 0, x - w / 2, y + h / 2, 0)
      uvs.push(u0, v0, u1, v0, u1, v1, u0, v1)
      indices.push(at, at + 1, at + 2, at, at + 2, at + 3)
    }
    const edge = STRIP_H / 2 - 0.9
    for (let c = 0; c < PER_STRIP; c++) {
      const n = s * PER_STRIP + c
      const x = -STRIP_L / 2 + LEADER + PITCH / 2 + c * PITCH
      place(`${n + 1} ▸`, x - 4, -edge)
      place(`${n + 1}A`, x + PITCH / 2, -edge)
      if (c % 3 === 1) place('PHOTOISM 400', x + 6, edge)
    }
    const textGeometry = new THREE.BufferGeometry()
    textGeometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
    textGeometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2))
    textGeometry.setIndex(indices)
    const text = new THREE.ShaderMaterial({
      uniforms: { uMap: { value: atlas.texture }, uColor: { value: rawColor('#e6e8ee') }, uShow: { value: 0 } },
      vertexShader: plainVertex,
      fragmentShader: textShader,
      transparent: true,
      depthTest: false,
      depthWrite: false,
    })
    const textMesh = new THREE.Mesh(textGeometry, text)
    textMesh.renderOrder = 1
    group.add(textMesh)

    for (let c = 0; c < PER_STRIP; c++) {
      const cell = cells[s * PER_STRIP + c]
      if (cell.frame < 0) continue
      const crop = cell.crop
      const material = new THREE.ShaderMaterial({
        uniforms: {
          uMap: { value: null },
          uSize: { value: new THREE.Vector2(cell.w, cell.h) },
          uMargin: { value: MARGIN },
          // Crop as uv offset and scale; the texture's v runs bottom to top.
          uCrop: { value: new THREE.Vector4(crop.x, 1 - crop.y - crop.h, crop.w, crop.h) },
          uMark: { value: 0 },
          uHot: { value: 0 },
          uGrey: { value: 0 },
          uShow: { value: 0 },
          uMotion: { value: new THREE.Vector2() },
          uCorner: { value: cornerColor },
        },
        vertexShader: plainVertex,
        fragmentShader: frameShader,
        transparent: true,
        depthTest: false,
        depthWrite: false,
      })
      const mesh = new THREE.Mesh(frameGeometry(cell.w, cell.h), material)
      mesh.position.x = -STRIP_L / 2 + LEADER + PITCH / 2 + c * PITCH
      mesh.rotation.z = cell.turn
      // Keepers last, so their corners lie over the neighbouring frames.
      mesh.renderOrder = cell.keeper >= 0 ? 3 : 2
      group.add(mesh)
      cell.mesh = mesh
      cell.material = material
    }
    scene.add(group)
    strips.push({ group, material, text, slide: 1 })
  }

  // The loupe draws a second, magnified view into a texture and shows it on a disc.
  const loupeTarget = new THREE.WebGLRenderTarget(2, 2, { samples: 4 })
  const loupeMaterial = new THREE.ShaderMaterial({
    uniforms: {
      uMap: { value: loupeTarget.texture },
      uRadius: { value: 90 },
      uOuter: { value: 100 },
      uOn: { value: 0 },
      uTable: { value: light },
    },
    vertexShader: plainVertex,
    fragmentShader: loupeShader,
    transparent: true,
    premultipliedAlpha: true,
    depthTest: false,
    depthWrite: false,
  })
  const loupeMesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), loupeMaterial)
  overlay.add(loupeMesh)

  // Layout: strips run across on wide screens and down on tall ones.
  let W = 1
  let H = 1
  let upright = false
  let stripTurn = 0
  let loupeRadius = 90
  const magnify = 2.4
  const timeline = gsap.timeline({ paused: true })
  const cam = { tx: 0, ty: 0, dist: 300, pitch: 0, yaw: 0, roll: 0 }
  const marks = keepers.map(() => ({ v: 0 }))
  const grey = { v: 0 }
  const divePoses: (typeof cam)[] = []
  let stripPositions: Point[] = []
  let along = { x: 1, y: 0 }

  function fit(w: number, h: number) {
    const tan = Math.tan(THREE.MathUtils.degToRad(FOV / 2))
    return Math.max(h / 2 / tan, w / 2 / (tan * (W / H)))
  }

  function worldOf(cell: Cell) {
    const s = Math.floor(cells.indexOf(cell) / PER_STRIP)
    const c = cells.indexOf(cell) % PER_STRIP
    const offset = -STRIP_L / 2 + LEADER + PITCH / 2 + c * PITCH
    return { x: stripPositions[s].x + along.x * offset, y: stripPositions[s].y + along.y * offset }
  }

  function layout() {
    W = gl.width
    H = gl.height
    upright = W / H < 0.9
    stripTurn = upright ? -Math.PI / 2 : 0
    along = upright ? { x: 0, y: -1 } : { x: 1, y: 0 }
    const across = upright ? { x: 1, y: 0 } : { x: 0, y: -1 }
    const step = STRIP_H + STRIP_GAP
    stripPositions = strips.map((_, s) => {
      const k = (s - (stripCount - 1) / 2) * step
      return { x: across.x * k, y: across.y * k }
    })
    strips.forEach(({ group }) => (group.rotation.z = stripTurn))

    camera.aspect = W / H
    camera.updateProjectionMatrix()
    loupeRadius = W < 720 ? 66 : 92
    const ratio = gl.renderer.getPixelRatio()
    const size = Math.round(loupeRadius * 2 * ratio)
    loupeTarget.setSize(size, size)
    loupeMaterial.uniforms.uRadius.value = loupeRadius
    loupeMaterial.uniforms.uOuter.value = loupeRadius + 14
    loupeMesh.scale.set((loupeRadius + 14) * 2, (loupeRadius + 14) * 2, 1)
    flat.left = -W / 2
    flat.right = W / 2
    flat.top = H / 2
    flat.bottom = -H / 2
    flat.updateProjectionMatrix()

    const sheetW = upright ? stripCount * step : STRIP_L
    const sheetH = upright ? STRIP_L : stripCount * step
    const overview = { tx: 0, ty: 0, dist: fit(sheetW, sheetH) * 1.08, pitch: 0, yaw: 0, roll: 0 }
    // Tilted back: on a tall screen, aim lower on the roll so its far end reaches the top.
    const tilt = upright
      ? { tx: 0, ty: -sheetH * 0.1, dist: overview.dist * 0.64, pitch: 0.86, yaw: 0.1, roll: 0 }
      : { tx: 0, ty: sheetH * 0.12, dist: overview.dist * 0.82, pitch: 0.92, yaw: 0.2, roll: 0 }
    const linger = { ...tilt, yaw: -tilt.yaw * 0.6, ty: tilt.ty - sheetH * 0.06 }
    const back = { tx: 0, ty: 0, dist: overview.dist * 1.1, pitch: 0.3, yaw: -0.07, roll: 0 }

    divePoses.length = 0
    keeperCells.forEach((cell) => {
      const at = worldOf(cell)
      // Turn the camera with the photo, so a sideways portrait arrives upright.
      const roll = stripTurn + cell.turn
      divePoses.push({ tx: at.x, ty: at.y, dist: fit(cell.w * 1.2, cell.h * 1.2), pitch: 0, yaw: 0, roll })
    })

    timeline.clear()
    timeline.set(cam, overview, 0)
    timeline.to(cam, { ...tilt, duration: TILT[1] - TILT[0], ease: 'power2.inOut' }, TILT[0])
    timeline.to(cam, { ...linger, duration: DIVE - TILT[1], ease: 'sine.inOut' }, TILT[1])
    timeline.set(grey, { v: 0 }, 0)
    timeline.to(grey, { v: 1, duration: 0.1, ease: 'power1.inOut' }, MARK + 0.01)
    marks.forEach((mark, j) => {
      timeline.set(mark, { v: 0 }, 0)
      timeline.to(mark, { v: 1, duration: 0.03, ease: 'back.out(2.2)' }, MARK + j * 0.011)
    })
    timeline.to(cam, { ...divePoses[0], duration: FIRST - DIVE, ease: 'expo.inOut' }, DIVE)
    for (let k = 1; k < divePoses.length; k++) {
      const start = FIRST + (k - 1) * STEP + STEP / 2
      const pose = divePoses[k]
      const lift = Math.max(divePoses[k - 1].dist, pose.dist) * 1.7
      // A whip pan: across, with a quick pull out and back in on the way.
      timeline.to(cam, { tx: pose.tx, ty: pose.ty, roll: pose.roll, duration: STEP / 2, ease: 'expo.inOut' }, start)
      timeline.to(cam, { dist: lift, duration: STEP / 4, ease: 'power2.in' }, start)
      timeline.to(cam, { dist: pose.dist, duration: STEP / 4, ease: 'power2.out' }, start + STEP / 4)
    }
    timeline.to(cam, { ...back, duration: 0.1, ease: 'power3.inOut' }, BACK)
    timeline.to({}, { duration: 1 - BACK - 0.1 }, BACK + 0.1)
    timeline.progress(shown, true)
    lastCentre.set(cam.tx, cam.ty, 0)
    dirty = true
  }

  // Motion state.
  let wanted = 0
  let shown = 0
  let entry = 0
  let entryShown = 0
  let hidden = -1
  let current = -2
  let dirty = true
  let hot = -1
  const loupe = { x: 0, y: 0, on: 0 }
  let pointerAt: Point | undefined
  const lastCentre = new THREE.Vector3()
  const motion = new THREE.Vector2()
  const vector = new THREE.Vector3()
  const Z = new THREE.Vector3(0, 0, 1)

  function applyCamera() {
    const direction = new THREE.Vector3(0, -Math.sin(cam.pitch), Math.cos(cam.pitch)).applyAxisAngle(Z, cam.yaw)
    camera.position.set(cam.tx, cam.ty, 0).addScaledVector(direction, cam.dist)
    camera.up.set(0, 1, 0).applyAxisAngle(Z, cam.yaw)
    camera.lookAt(cam.tx, cam.ty, 0)
    camera.rotateZ(cam.roll)
    camera.updateMatrixWorld()
  }

  /** World point to stage pixels. */
  function toStage(point: THREE.Vector3): Point {
    vector.copy(point).project(camera)
    return { x: (vector.x * 0.5 + 0.5) * W, y: (0.5 - vector.y * 0.5) * H }
  }

  function quadOf(cell: Cell): Quad | null {
    if (!cell.mesh || !cell.ready) return null
    const origin = gl.origin()
    const { w, h } = cell
    const corner = (x: number, y: number) => {
      const p = toStage(new THREE.Vector3(x, y, 0).applyMatrix4(cell.mesh!.matrixWorld))
      return { x: origin.x + p.x, y: origin.y + p.y }
    }
    return [corner(-w / 2, h / 2), corner(w / 2, h / 2), corner(w / 2, -h / 2), corner(-w / 2, -h / 2)]
  }

  function pick(x: number, y: number) {
    raycaster.setFromCamera(new THREE.Vector2((x / W) * 2 - 1, 1 - (y / H) * 2), camera)
    const meshes = cells.filter((cell) => cell.mesh && cell.ready).map((cell) => cell.mesh!)
    for (const hit of raycaster.intersectObjects(meshes, false)) {
      const cell = cells.find((candidate) => candidate.mesh === hit.object)!
      const local = hit.object.worldToLocal(hit.point.clone())
      if (Math.abs(local.x) <= cell.w / 2 && Math.abs(local.y) <= cell.h / 2) return cell
    }
    return undefined
  }

  /** How far into the dive the camera is: 0 over the sheet, 1 close on a keeper. */
  const diving = (t: number) => smoothstep(DIVE, FIRST - 0.02, t) * (1 - smoothstep(BACK, BACK + 0.06, t))

  function scroll(state: ScrollState) {
    wanted = state.progress
    entry = state.entry
  }

  function frame(dt: number) {
    const before = shown
    shown += (wanted - shown) * (dt === 0 ? 1 : approach(dt, 110))
    if (Math.abs(wanted - shown) < 0.00002) shown = wanted
    entryShown += (entry - entryShown) * (dt === 0 ? 1 : approach(dt, 90))
    timeline.progress(shown, true)
    const t = shown

    // The strips slide in one after another as the section arrives.
    strips.forEach((strip, s) => {
      const arrive = smoothstep(0.05 + s * 0.1, 0.55 + s * 0.1, entryShown)
      const slide = (1 - arrive) * STRIP_L * 1.25
      strip.group.position.set(stripPositions[s].x + along.x * slide, stripPositions[s].y + along.y * slide, 0)
      strip.material.uniforms.uShow.value = arrive
      strip.text.uniforms.uShow.value = arrive
      strip.slide = arrive
    })

    applyCamera()
    scene.updateMatrixWorld()

    // Smear along the pan: where last frame's centre has moved to on screen.
    const moved = toStage(lastCentre)
    motion.set(moved.x - W / 2, -(moved.y - H / 2))
    if (dt === 0 || motion.length() > W) motion.set(0, 0)
    lastCentre.set(cam.tx, cam.ty, 0)
    const pxPerMm = H / (2 * cam.dist * Math.tan(THREE.MathUtils.degToRad(FOV / 2)))
    const smear = motion.length() > 0.6 ? motion.clone().multiplyScalar(1.6) : motion.set(0, 0)

    const dive = diving(t)
    const loupeWanted = !pointerAt && t > 0.02 && t < 0.26 ? smoothstep(0.02, 0.05, t) * (1 - smoothstep(0.22, 0.26, t)) : 0
    // No loupe while a photo is away in the viewer.
    const loupeOn = hidden >= 0 ? 0 : pointerAt ? 1 - smoothstep(0.1, 0.4, dive) : loupeWanted
    if (pointerAt) {
      loupe.x = pointerAt.x
      loupe.y = pointerAt.y
    } else {
      const sweep = clamp((t - 0.02) / 0.24)
      loupe.x = W * (0.18 + 0.64 * sweep)
      loupe.y = H * (0.55 + 0.16 * Math.sin(sweep * Math.PI * 2))
    }
    loupe.on += (loupeOn - loupe.on) * (dt === 0 ? 1 : approach(dt, 90))
    // Hot: the keeper under the loupe, or under the pointer during the dive.
    const under = loupe.on > 0.5 ? pick(loupe.x, loupe.y) : pointerAt ? pick(pointerAt.x, pointerAt.y) : undefined
    hot = under && under.keeper >= 0 ? under.keeper : -1

    let busy = Math.abs(shown - before) > 0.00001 || Math.abs(entryShown - entry) > 0.0005 || smear.lengthSq() > 0
    cells.forEach((cell) => {
      if (!cell.material) return
      const uniforms = cell.material.uniforms
      const s = Math.floor(cells.indexOf(cell) / PER_STRIP)
      uniforms.uShow.value = cell.ready && (cell.keeper < 0 || cell.keeper !== hidden) ? strips[s].slide : 0
      uniforms.uMark.value = cell.keeper >= 0 ? marks[cell.keeper].v : 0
      uniforms.uGrey.value = cell.keeper >= 0 ? 0 : grey.v
      const heat = cell.keeper >= 0 && cell.keeper === hot ? 1 : 0
      const nextHeat = dt === 0 ? heat : uniforms.uHot.value + (heat - uniforms.uHot.value) * approach(dt, 80)
      if (Math.abs(nextHeat - uniforms.uHot.value) > 0.001) busy = true
      uniforms.uHot.value = nextHeat
      // Screen smear into this frame's own uv: undo its turn on screen, then its size.
      const turn = -(stripTurn + cell.turn - cam.roll)
      const local = smear.clone().rotateAround(new THREE.Vector2(), turn).divideScalar(pxPerMm)
      uniforms.uMotion.value.set(local.x / cell.w, local.y / cell.h)
    })
    strips.forEach(({ material }) => {
      const local = smear.clone().rotateAround(new THREE.Vector2(), -(stripTurn - cam.roll)).divideScalar(pxPerMm)
      material.uniforms.uMotion.value.copy(local)
    })

    // Labels follow the keeper the camera is on during the dive.
    let next = -1
    if (t > FIRST - 0.03 && t < BACK + 0.02) next = clamp(Math.round((t - FIRST - STEP / 4) / STEP), 0, keepers.length - 1)
    if (next !== current) {
      current = next
      setCurrent(next)
    }

    loupeMaterial.uniforms.uOn.value = loupe.on
    if (loupe.on > 0.001) busy = true
    if (!busy && !dirty && dt !== 0) return
    dirty = false

    gl.renderer.setRenderTarget(null)
    gl.renderer.render(scene, camera)
    if (loupe.on > 0.01) {
      const size = (loupeRadius * 2) / magnify
      loupeCamera.copy(camera)
      loupeCamera.setViewOffset(W, H, loupe.x - size / 2, loupe.y - size / 2, size, size)
      loupeCamera.updateProjectionMatrix()
      gl.renderer.setRenderTarget(loupeTarget)
      gl.renderer.setClearColor(0x000000, 0)
      gl.renderer.clear()
      gl.renderer.render(scene, loupeCamera)
      gl.renderer.setRenderTarget(null)
      loupeMesh.position.set(loupe.x - W / 2, H / 2 - loupe.y, 0)
      gl.renderer.autoClear = false
      gl.renderer.render(overlay, flat)
      gl.renderer.autoClear = true
    }
  }

  let alive = true
  const keeperSide = coarse ? 1100 : 1440
  const outtakeSide = coarse ? 480 : 640
  cells.forEach((cell) => {
    if (cell.frame < 0 || !cell.material) return
    gl.photo(roll[cell.frame].src, cell.keeper >= 0 ? keeperSide : outtakeSide)
      .then(({ texture }) => {
        if (!alive) return
        cell.material!.uniforms.uMap.value = texture
        cell.ready = true
        dirty = true
      })
      .catch(() => {})
  })

  layout()

  return {
    length: 7,
    mood: ({ entry, progress }) => smoothstep(0.2, 0.9, entry) * (1 - smoothstep(0.96, 1, progress)),
    scroll,
    progressFor: (i) => FIRST + i * STEP + 0.004,
    reveal(_i, immediate) {
      if (!immediate) return
      shown = wanted
      entryShown = entry
      dirty = true
    },
    pointer(x, y) {
      pointerAt = { x, y }
      const cell = pick(x, y)
      const keeper = cell && cell.keeper >= 0 ? cell.keeper : -1
      // The keeper's own corners thicken to show the lock, so the cursor stays small.
      return { keeper, mode: diving(shown) < 0.4 ? 'loupe' : 'free' }
    },
    leave() {
      pointerAt = undefined
    },
    click(x, y) {
      const cell = pick(x, y)
      return cell && cell.keeper >= 0 ? { keeper: cell.keeper, open: true } : null
    },
    quad: (i) => quadOf(keeperCells[i]),
    crop: (i) => keeperCells[i].crop,
    bounds(i) {
      const quad = quadOf(keeperCells[i])
      return quad ? boundsOf(quad) : null
    },
    hide(i) {
      hidden = i
      dirty = true
    },
    frame,
    resize: layout,
    destroy() {
      alive = false
      timeline.kill()
      stripGeometry.dispose()
      frameGeometries.forEach((geometry) => geometry.dispose())
      loupeMesh.geometry.dispose()
      loupeMaterial.dispose()
      loupeTarget.dispose()
      atlas.texture.dispose()
      strips.forEach(({ group, material, text }) => {
        material.dispose()
        text.dispose()
        group.traverse((object) => {
          if (object instanceof THREE.Mesh && object.geometry !== stripGeometry) {
            if (![...frameGeometries.values()].includes(object.geometry)) object.geometry.dispose()
          }
        })
      })
      cells.forEach((cell) => cell.material?.dispose())
    },
  }
}
