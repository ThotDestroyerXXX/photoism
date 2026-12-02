import * as THREE from 'three'
import { FULL, GLSL, approach, boundsOf, clamp, rawColor, smoothstep, type Point, type Quad } from './gl.ts'
import type { Context, ScrollState, Variant } from './variant.ts'

const FOV = 36
/** Focus distances engraved on the barrel, nearest at the first photo. */
const DISTANCES = [0.3, 0.4, 0.5, 0.7, 1, 1.5, 2, 3, 5, 10, Infinity]
/** Share of the pin spent turning through the photos; the rest rolls the last one away. */
const RUN = 0.9

/** Bends a plane onto a barrel lying on its side, front at z = 0, in CSS pixels. */
const vertexShader = /* glsl */ `
uniform float uRadius;
uniform float uCenter;
uniform float uX;
uniform vec2 uSize;
varying vec2 vUv;
varying float vAngle;
void main() {
  vUv = uv;
  float s = uCenter + position.y * uSize.y;
  float a = clamp(s / uRadius, -3.0, 3.0);
  vAngle = a;
  vec3 p = vec3(uX + position.x * uSize.x, uRadius * sin(a), uRadius * (cos(a) - 1.0));
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
}`

const fade = /* glsl */ `
float rim(float angle, float horizon) {
  return 1.0 - smoothstep(horizon - 0.45, horizon - 0.08, abs(angle));
}`

const photoShader = /* glsl */ `
uniform sampler2D uMap;
uniform vec2 uSize;
uniform float uVelocity;
uniform float uDefocus;
uniform float uFocus;
uniform float uHorizon;
uniform float uShow;
varying vec2 vUv;
varying float vAngle;
${GLSL}
${fade}
void main() {
  // In focus across the front photo (uFocus is its half height, as an angle), then falling off.
  float off = abs(vAngle);
  float beyond = smoothstep(uFocus, uFocus + 0.55, off);
  float blur = clamp(beyond * 1.25 + uDefocus, 0.0, 1.4);
  float bias = blur * 2.2;
  vec3 color = soften(uMap, vUv, blur * 16.0 / uSize, vec2(0.0, uVelocity * 80.0 / uSize.y), bias);
  color = fringe(uMap, color, vUv, vec2(0.0, uVelocity * (0.004 + off * 0.03)), bias);
  color *= mix(1.0, 0.16, smoothstep(uFocus, uHorizon, off));
  gl_FragColor = vec4(color, rounded(vUv, uSize, 6.0) * rim(vAngle, uHorizon) * uShow);
}`

/** Tick marks every fifth of a stop, longer at each engraved distance. */
const scaleShader = /* glsl */ `
uniform vec2 uSize;
uniform float uStart;
uniform float uSpacing;
uniform float uEnd;
uniform float uHorizon;
uniform float uShow;
uniform vec3 uColor;
varying vec2 vUv;
varying float vAngle;
${fade}
float tick(float arc, float spacing, float width) {
  float d = abs(fract(arc / spacing + 0.5) - 0.5) * spacing;
  float aa = max(fwidth(arc), 0.0001);
  return 1.0 - smoothstep(width - aa, width + aa, d);
}
void main() {
  float arc = uStart + (1.0 - vUv.y) * uSize.y;
  float x = vUv.x * uSize.x;
  float minor = tick(arc, uSpacing / 5.0, 0.6) * step(x, uSize.x * 0.3) * 0.55;
  float major = tick(arc, uSpacing, 0.85) * step(x, uSize.x * 0.62);
  float inside = step(-1.0, arc) * step(arc, uEnd + 1.0);
  float rail = (1.0 - smoothstep(0.5, 1.5, x)) * 0.35;
  float alpha = max(max(minor, major) * inside, rail) * rim(vAngle, uHorizon) * uShow;
  gl_FragColor = vec4(uColor, alpha);
}`

/** Text drawn white on a canvas; only its coverage is used, so edges never darken. */
const labelShader = /* glsl */ `
uniform sampler2D uMap;
uniform float uHorizon;
uniform float uShow;
uniform vec3 uColor;
varying vec2 vUv;
varying float vAngle;
${fade}
void main() {
  float coverage = texture2D(uMap, vUv).a;
  gl_FragColor = vec4(uColor, coverage * rim(vAngle, uHorizon) * uShow);
}`

/**
 * Focus ring: the nine keepers wrap a lens barrel lying on its side. Scrolling
 * turns the ring, so photos roll up and over; only the one in front is sharp.
 */
export default function createRing({ stage, gl, keepers, coarse, setCurrent }: Context): Variant {
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(FOV, 1, 1, 10000)
  const photoGeometry = new THREE.PlaneGeometry(1, 1, 1, 48)
  const stripGeometry = new THREE.PlaneGeometry(1, 1, 1, 400)
  const labelGeometry = new THREE.PlaneGeometry(1, 1, 1, 4)
  const shared = {
    uRadius: { value: 1 },
    uHorizon: { value: 1 },
    uVelocity: { value: 0 },
    uDefocus: { value: 1 },
    uFocus: { value: 0.3 },
  }

  const photos = keepers.map((keeper) => {
    const material = new THREE.ShaderMaterial({
      uniforms: {
        uRadius: shared.uRadius,
        uHorizon: shared.uHorizon,
        uVelocity: shared.uVelocity,
        uDefocus: shared.uDefocus,
        uFocus: shared.uFocus,
        uMap: { value: null },
        uCenter: { value: 0 },
        uX: { value: 0 },
        uSize: { value: new THREE.Vector2(1, 1) },
        uShow: { value: 0 },
      },
      vertexShader,
      fragmentShader: photoShader,
      transparent: true,
      depthWrite: false,
    })
    const mesh = new THREE.Mesh(photoGeometry, material)
    mesh.frustumCulled = false
    mesh.visible = false
    scene.add(mesh)
    return { mesh, material, aspect: keeper.width / keeper.height, w: 1, h: 1, ready: false }
  })

  // The engraving: a scale on the right, frame numbers on the left.
  const ink = '#8c93a6'
  const scaleMaterial = new THREE.ShaderMaterial({
    uniforms: {
      uRadius: shared.uRadius,
      uHorizon: shared.uHorizon,
      uCenter: { value: 0 },
      uX: { value: 0 },
      uSize: { value: new THREE.Vector2(1, 1) },
      uStart: { value: 0 },
      uSpacing: { value: 100 },
      uEnd: { value: 1000 },
      uShow: { value: 1 },
      uColor: { value: rawColor(ink) },
    },
    vertexShader,
    fragmentShader: scaleShader,
    transparent: true,
    depthWrite: false,
  })
  const scale = new THREE.Mesh(stripGeometry, scaleMaterial)
  scale.frustumCulled = false
  scene.add(scale)

  const font = (size: number, weight = 450) => `${weight} ${size}px 'Geist Mono Variable', ui-monospace, monospace`
  const makeLabel = (text: string, size: number, color: string) => {
    const { texture, width, height } = gl.text(text, font(size), '#fff')
    const material = new THREE.ShaderMaterial({
      uniforms: {
        uRadius: shared.uRadius,
        uHorizon: shared.uHorizon,
        uColor: { value: rawColor(color) },
        uMap: { value: texture },
        uCenter: { value: 0 },
        uX: { value: 0 },
        uSize: { value: new THREE.Vector2(width, height) },
        uShow: { value: 1 },
      },
      vertexShader,
      fragmentShader: labelShader,
      transparent: true,
      depthWrite: false,
    })
    const mesh = new THREE.Mesh(labelGeometry, material)
    mesh.frustumCulled = false
    scene.add(mesh)
    return { mesh, material, width, height }
  }
  const distanceLabels = DISTANCES.map((value) => makeLabel(Number.isFinite(value) ? String(value) : '∞', 13, ink))
  const frameLabels = keepers.map((_, i) => makeLabel(String(i + 1).padStart(2, '0'), 12, ink))

  // The fixed index mark the scale turns past.
  const index = document.createElement('div')
  index.className = 'ring-index'
  index.setAttribute('aria-hidden', 'true')
  stage.append(index)

  // Layout, in CSS pixels. `arcs[i]` is how far round the ring photo i sits from the first.
  let W = 1
  let H = 1
  let D = 1
  let radius = 1
  let gap = 1
  let horizon = 1
  let spacing = 1
  let arcs: number[] = []
  let scaleShown = true

  function layout() {
    W = gl.width
    H = gl.height
    const narrow = W < 720
    const boxH = H * (narrow ? 0.6 : 0.68)
    const boxW = W * (narrow ? 0.86 : 0.56)
    for (const photo of photos) {
      if (photo.aspect > boxW / boxH) {
        photo.w = boxW
        photo.h = boxW / photo.aspect
      } else {
        photo.h = boxH
        photo.w = boxH * photo.aspect
      }
      photo.material.uniforms.uSize.value.set(photo.w, photo.h)
    }
    gap = H * 0.075
    radius = H * (narrow ? 0.85 : 0.95)
    arcs = [0]
    for (let i = 1; i < photos.length; i++) arcs[i] = arcs[i - 1] + photos[i - 1].h / 2 + gap + photos[i].h / 2
    spacing = arcs[arcs.length - 1] / (DISTANCES.length - 1)

    D = H / 2 / Math.tan(THREE.MathUtils.degToRad(FOV / 2))
    camera.fov = FOV
    camera.aspect = W / H
    camera.position.set(0, 0, D)
    camera.near = D * 0.05
    camera.far = D * 10
    camera.updateProjectionMatrix()
    horizon = Math.acos(radius / (radius + D))
    shared.uFocus.value = (Math.max(...photos.map((photo) => photo.h)) / 2 / radius) * 0.92

    const widest = Math.max(...photos.map((photo) => photo.w))
    const stripX = widest / 2 + 56
    const stripW = 64
    scaleShown = !narrow && W / 2 - stripX > 170
    const start = -H
    const end = arcs[arcs.length - 1] + H
    scale.visible = scaleShown
    scaleMaterial.uniforms.uX.value = stripX + stripW / 2
    scaleMaterial.uniforms.uSize.value.set(stripW, end - start)
    scaleMaterial.uniforms.uStart.value = start
    scaleMaterial.uniforms.uSpacing.value = spacing
    scaleMaterial.uniforms.uEnd.value = arcs[arcs.length - 1]
    stripCenter = (start + end) / 2
    distanceLabels.forEach((label) => {
      label.mesh.visible = scaleShown
      label.material.uniforms.uX.value = stripX + stripW * 0.62 + 12 + label.width / 2
    })
    frameLabels.forEach((label) => {
      label.mesh.visible = scaleShown
      label.material.uniforms.uX.value = -stripX - label.width / 2
    })
    index.hidden = !scaleShown
    index.style.setProperty('--x', `${W / 2 + stripX - 12}px`)
    dirty = true
  }
  let stripCenter = 0

  // Motion state. `phi` is how far the ring has turned, as arc length.
  let target = 0
  let phi = 0
  let last = 0
  let velocity = 0
  let defocus = 1
  let defocusTarget = 1
  let hidden = -1
  let current = -2
  let entered = false
  let dirty = true

  function scroll({ entry, progress }: ScrollState) {
    const n = photos.length
    const run = (Math.min(progress, RUN) / RUN) * (n - 1)
    const k = Math.min(Math.floor(run), n - 2)
    // A detent at each photo: the ring rests, then turns.
    const step = smoothstep(0.3, 0.7, run - k)
    let at = arcs[k] + (arcs[k + 1] - arcs[k]) * step
    const rise = 1 - smoothstep(0.1, 1, entry)
    at -= rise * (photos[0].h + gap) * 1.6
    const away = smoothstep(RUN, 1, progress)
    const lastPhoto = photos[n - 1]
    at += away * (lastPhoto.h * 1.1 + gap)
    target = at
    defocusTarget = rise * 1.1 + away * 0.9
    entered = entry > 0.55
  }

  function nearest() {
    let best = 0
    for (let i = 1; i < arcs.length; i++) if (Math.abs(phi - arcs[i]) < Math.abs(phi - arcs[best])) best = i
    return best
  }

  /** Screen position of a point on the barrel: `x` across, `arc` from the front. */
  function project(x: number, arc: number): Point {
    const a = clamp(arc / shared.uRadius.value, -horizon, horizon)
    const r = shared.uRadius.value
    const y = r * Math.sin(a)
    const z = r * (Math.cos(a) - 1)
    const f = D / (D - z)
    const origin = gl.origin()
    return { x: origin.x + W / 2 + x * f, y: origin.y + H / 2 - y * f }
  }

  function visible(i: number) {
    const center = phi - arcs[i]
    return photos[i].ready && Math.abs(center) - photos[i].h / 2 < horizon * shared.uRadius.value * 0.8
  }

  function quad(i: number): Quad | null {
    if (!visible(i)) return null
    const { w, h } = photos[i]
    const c = phi - arcs[i]
    return [project(-w / 2, c + h / 2), project(w / 2, c + h / 2), project(w / 2, c - h / 2), project(-w / 2, c - h / 2)]
  }

  /** The keeper under a stage point: a ray against the barrel, then the photo at that arc. */
  function pick(x: number, y: number) {
    const r = shared.uRadius.value
    const dx = x - W / 2
    const dy = -(y - H / 2)
    const dz = -D
    const oz = D + r
    const a = dy * dy + dz * dz
    const b = 2 * oz * dz
    const c = oz * oz - r * r
    const disc = b * b - 4 * a * c
    if (disc < 0) return -1
    const t = (-b - Math.sqrt(disc)) / (2 * a)
    const angle = Math.atan2(t * dy, oz + t * dz)
    if (Math.abs(angle) > horizon * 0.85) return -1
    const arc = angle * r
    const across = t * dx
    for (let i = 0; i < photos.length; i++) {
      const { w, h, ready } = photos[i]
      if (ready && Math.abs(arc - (phi - arcs[i])) <= h / 2 && Math.abs(across) <= w / 2) return i
    }
    return -1
  }

  function frame(dt: number) {
    const before = phi
    phi += (target - phi) * approach(dt, 110)
    const speed = dt > 0 ? (phi - last) / dt : 0
    last = phi
    velocity += (clamp(speed / 2.2, -1, 1) - velocity) * approach(dt, 70)
    if (Math.abs(velocity) < 0.0005) velocity = 0
    defocus += (defocusTarget - defocus) * approach(dt, 140)
    shared.uRadius.value = radius * (1 - 0.42 * Math.abs(velocity))
    shared.uVelocity.value = velocity
    shared.uDefocus.value = defocus
    shared.uHorizon.value = horizon

    let fading = false
    photos.forEach((photo, i) => {
      const uniforms = photo.material.uniforms
      uniforms.uCenter.value = phi - arcs[i]
      const want = photo.ready && i !== hidden ? 1 : 0
      const show = i === hidden || dt === 0 ? want : uniforms.uShow.value + (want - uniforms.uShow.value) * approach(dt, 220)
      if (Math.abs(show - want) > 0.002) fading = true
      uniforms.uShow.value = Math.abs(show - want) < 0.002 ? want : show
      photo.mesh.visible = uniforms.uShow.value > 0.001 && Math.abs(uniforms.uCenter.value) < radius * 2.6
    })
    scaleMaterial.uniforms.uCenter.value = phi - stripCenter
    distanceLabels.forEach((label, i) => (label.material.uniforms.uCenter.value = phi - i * spacing))
    frameLabels.forEach((label, i) => (label.material.uniforms.uCenter.value = phi - arcs[i]))

    const next = entered ? nearest() : -1
    if (next !== current) {
      current = next
      setCurrent(next)
    }

    const moving =
      Math.abs(phi - before) > 0.01 || Math.abs(target - phi) > 0.05 || velocity !== 0 || Math.abs(defocus - defocusTarget) > 0.001
    if (moving || fading || dirty || dt === 0) {
      gl.renderer.render(scene, camera)
      dirty = false
    }
  }

  let alive = true
  const maxSide = coarse ? 1100 : 1440
  keepers.forEach((keeper, i) => {
    gl.photo(keeper.src, maxSide)
      .then(({ texture }) => {
        if (!alive) return
        photos[i].material.uniforms.uMap.value = texture
        photos[i].ready = true
        dirty = true
      })
      .catch(() => {})
  })

  layout()

  return {
    length: 6,
    mood: ({ entry, progress }) => smoothstep(0.3, 0.95, entry) * (1 - smoothstep(0.93, 1, progress)),
    scroll,
    progressFor: (i) => (i / (photos.length - 1)) * RUN,
    reveal(_i, immediate) {
      if (!immediate) return
      phi = last = target
      velocity = 0
      defocus = defocusTarget
      dirty = true
    },
    pointer: (x, y) => ({ keeper: pick(x, y), mode: 'lock' }),
    leave() {},
    click(x, y) {
      const i = pick(x, y)
      return i < 0 ? null : { keeper: i, open: i === current }
    },
    quad,
    crop: () => FULL,
    bounds(i) {
      const corners = quad(i)
      if (!corners) return null
      const { w } = photos[i]
      const c = phi - arcs[i]
      return boundsOf([...corners, project(-w / 2, c), project(w / 2, c)])
    },
    hide(i) {
      hidden = i
      dirty = true
    },
    frame,
    resize: layout,
    destroy() {
      alive = false
      index.remove()
      photoGeometry.dispose()
      stripGeometry.dispose()
      labelGeometry.dispose()
      photos.forEach(({ material }) => material.dispose())
      scaleMaterial.dispose()
      ;[...distanceLabels, ...frameLabels].forEach(({ material }) => material.dispose())
    },
  }
}
