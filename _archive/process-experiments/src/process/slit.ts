import gsap from 'gsap'
import * as THREE from 'three'
import { rawColor } from '../work/gl.ts'
import { clamp, smoothstep } from '../work/math.ts'
import {
  COBALT,
  PAPER,
  PROCESS_GLSL,
  SCREEN_VERTEX,
  coverWindow,
  easeIn,
  inOut,
  loadPhotos,
  rectIn,
  screenQuad,
  splitNames,
  stepSwitch,
  textStep,
} from './common.ts'
import type { Context, FrameState, Version } from './version.ts'

/**
 * Slit-scan. The photo is cut into vertical slices, each seeing the scroll a
 * little later than the one to its left, so scrolling tears the picture into a
 * smeared ribbon and stopping springs it back. Between steps the slices flip
 * one by one to the next photo.
 */

/** How much later the rightmost slice sees the scroll, in milliseconds. */
const DELAY = 340
/** Spring for each slice's offset: stiffness and damping, per second. Underdamped, so it overshoots. */
const STIFFNESS = 170
const DAMPING = 13
/** How far apart in time successive slices start their flip, as a share of the flip. */
const STAGGER = 0.9

const backgroundShader = /* glsl */ `
uniform vec2 uView;
uniform float uColumns;
uniform float uDrop;
uniform float uFall;
uniform vec3 uCobalt;
uniform vec3 uPaper;
varying vec2 vScreen;
${PROCESS_GLSL}
void main() {
  vec2 px = vec2(vScreen.x, 1.0 - vScreen.y) * uView;
  // Cobalt arrives as a blind of strips dropping one after another, and falls away at the end.
  float column = floor(px.x / uView.x * uColumns);
  float order = column / uColumns * 0.7 + hash12(vec2(column, 5.0)) * 0.3;
  float drop = clamp(uDrop * 1.8 - 0.8 * order, 0.0, 1.0);
  drop = 1.0 - pow(1.0 - drop, 3.0);
  float fall = clamp(uFall * 1.8 - 0.8 * order, 0.0, 1.0);
  fall = fall * fall * fall;
  float top = (drop - 1.0 + fall) * uView.y;
  float bottom = top + uView.y;
  float covered = step(top, px.y) * step(px.y, bottom);
  float edge = 1.0 - smoothstep(0.0, 3.0, abs(px.y - bottom));
  gl_FragColor = vec4(mix(uPaper, uCobalt * (1.0 - edge * 0.3), covered), 1.0);
}`

const sliceVertex = /* glsl */ `
attribute float aIndex;
attribute float aOffset;
attribute float aStretch;
attribute float aAngle;
uniform vec4 uPlate;
uniform vec2 uView;
uniform float uCount;
varying vec2 vUvA;
varying vec2 vUvB;
varying float vTurn;
varying float vStretch;
void main() {
  float w = uPlate.z / uCount;
  float s = sin(aAngle);
  // Slices part slightly while they move or turn.
  float apart = clamp((aStretch - 1.0) * 4.0 + abs(s), 0.0, 1.0);
  // At rest slices overlap by a fraction of a pixel, so no seams show between them.
  float width = w * (1.0 - 0.12 * apart) + 0.8 * (1.0 - apart);
  vec3 local = vec3(position.x * width, position.y * uPlate.w * aStretch, 0.0);
  // Turn about the slice's own vertical axis, lifting toward the camera mid-turn.
  vec3 turned = vec3(local.x * cos(aAngle), local.y, -local.x * s + abs(s) * w * 2.5);
  float x = uPlate.x + (aIndex + 0.5) * w - uView.x * 0.5;
  float y = uView.y * 0.5 - (uPlate.y + uPlate.w * 0.5) - aOffset;
  vUvA = vec2((aIndex + 0.5 + position.x) / uCount, 0.5 - position.y);
  // The back face is seen mirrored, so its uv runs the other way across the slice.
  vUvB = vec2((aIndex + 0.5 - position.x) / uCount, 0.5 - position.y);
  vTurn = abs(s);
  vStretch = aStretch;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(turned + vec3(x, y, 0.0), 1.0);
}`

const sliceFragment = /* glsl */ `
uniform sampler2D uMapA;
uniform sampler2D uMapB;
uniform vec4 uWinA;
uniform vec4 uWinB;
uniform float uSolidA;
uniform float uSolidB;
uniform vec3 uColorA;
uniform vec3 uColorB;
uniform vec3 uCobalt;
varying vec2 vUvA;
varying vec2 vUvB;
varying float vTurn;
varying float vStretch;
${PROCESS_GLSL}
/** A stretched slice smears vertically, like a long exposure through a moving slit. */
vec3 smear(sampler2D map, vec4 win, vec2 uv) {
  vec3 sum = vec3(0.0);
  float spread = (vStretch - 1.0) * 0.09;
  for (int i = 0; i < 4; i++) {
    sum += texture2D(map, photoUv(win, uv + vec2(0.0, (float(i) / 3.0 - 0.5) * spread))).rgb;
  }
  return sum * 0.25;
}
void main() {
  vec3 a = mix(smear(uMapA, uWinA, vUvA), uColorA, uSolidA);
  vec3 b = mix(smear(uMapB, uWinB, vUvB), uColorB, uSolidB);
  vec3 color = gl_FrontFacing ? a : b;
  color *= 1.0 - 0.45 * vTurn;
  color = mix(color, uCobalt, vTurn * 0.25);
  gl_FragColor = vec4(color, 1.0);
}`

export default function createSlit(context: Context): Version {
  const { gl, steps, plate, stage, pointer, coarse } = context
  const { photos, dispose: disposePhotos } = loadPhotos(gl, steps, coarse)
  const count = coarse ? 40 : 80
  const cobalt = rawColor(COBALT)
  const paper = rawColor(PAPER)

  const background = new THREE.ShaderMaterial({
    uniforms: {
      uView: { value: new THREE.Vector2() },
      uColumns: { value: coarse ? 18 : 36 },
      uDrop: { value: 0 },
      uFall: { value: 0 },
      uCobalt: { value: cobalt },
      uPaper: { value: paper },
    },
    vertexShader: SCREEN_VERTEX,
    fragmentShader: backgroundShader,
    depthTest: false,
    depthWrite: false,
  })
  const backdrop = screenQuad(background)
  backdrop.renderOrder = -1

  // One quad drawn `count` times; per-slice values change every frame.
  const plane = new THREE.PlaneGeometry(1, 1)
  const geometry = new THREE.InstancedBufferGeometry()
  geometry.index = plane.index
  geometry.setAttribute('position', plane.getAttribute('position'))
  geometry.instanceCount = count
  const perSlice = (name: string, fill = 0) => {
    const attribute = new THREE.InstancedBufferAttribute(new Float32Array(count).fill(fill), 1)
    attribute.setUsage(THREE.DynamicDrawUsage)
    geometry.setAttribute(name, attribute)
    return attribute
  }
  const indexAttribute = perSlice('aIndex')
  indexAttribute.array.forEach((_, i) => (indexAttribute.array[i] = i))
  const offsets = perSlice('aOffset')
  const stretches = perSlice('aStretch', 1)
  const angles = perSlice('aAngle')

  const uniforms = {
    uPlate: { value: new THREE.Vector4() },
    uView: { value: new THREE.Vector2() },
    uCount: { value: count },
    uMapA: { value: photos[0].texture as THREE.Texture },
    uMapB: { value: photos[0].texture as THREE.Texture },
    uWinA: { value: new THREE.Vector4(0, 0, 1, 1) },
    uWinB: { value: new THREE.Vector4(0, 0, 1, 1) },
    uSolidA: { value: 1 },
    uSolidB: { value: 0 },
    uColorA: { value: cobalt },
    uColorB: { value: paper },
    uCobalt: { value: cobalt },
  }
  const slices = new THREE.Mesh(
    geometry,
    new THREE.ShaderMaterial({
      uniforms,
      vertexShader: sliceVertex,
      fragmentShader: sliceFragment,
      side: THREE.DoubleSide,
    }),
  )
  slices.frustumCulled = false

  const scene = new THREE.Scene()
  scene.add(backdrop, slices)
  const camera = new THREE.PerspectiveCamera(30, 1, 1, 10000)

  let box = rectIn(plate, stage)
  function resize() {
    box = rectIn(plate, stage)
    uniforms.uPlate.value.set(box.left, box.top, box.width, box.height)
    uniforms.uView.value.set(gl.width, gl.height)
    background.uniforms.uView.value.set(gl.width, gl.height)
    // One CSS pixel per unit on the plane the slices rest on.
    const distance = gl.height / 2 / Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))
    camera.position.set(0, 0, distance)
    camera.near = distance / 10
    camera.far = distance * 10
    camera.aspect = gl.width / gl.height
    camera.updateProjectionMatrix()
  }
  resize()

  // Recent scroll positions in a ring, so each slice can look back by its own delay.
  const SAMPLES = 128
  const times = new Float64Array(SAMPLES)
  const travels = new Float64Array(SAMPLES)
  let newest = -1
  let filled = 0
  let clock = 0
  function record(travel: number) {
    newest = (newest + 1) % SAMPLES
    times[newest] = clock
    travels[newest] = travel
    filled = Math.min(filled + 1, SAMPLES)
  }
  /** The scroll position at an earlier time, between the two samples either side of it. */
  function travelAt(time: number) {
    let newer = newest
    for (let n = 1; n < filled; n++) {
      const older = (newest - n + SAMPLES) % SAMPLES
      if (times[older] <= time) {
        const span = times[newer] - times[older] || 1
        return travels[older] + (travels[newer] - travels[older]) * clamp((time - times[older]) / span)
      }
      newer = older
    }
    return travels[newer]
  }

  const position = new Float32Array(count)
  const speed = new Float32Array(count)
  const order = Array.from({ length: count }, (_, i) => i / (count - 1) + Math.sin(i * 0.9) * 0.06)

  // Step names drop in letter by letter; while scrolling, each letter lags by its place in the line.
  const names = splitNames(steps)
  const lags = names.map((split) => split.chars.map((char) => ({ char, at: 0, set: gsap.quickSetter(char, 'y', 'px') })))
  const text = stepSwitch(
    steps,
    (index, direction) => {
      const { element } = steps[index]
      gsap.killTweensOf([element, ...element.querySelectorAll('*')])
      gsap.set(element, { opacity: 1 })
      const width = element.clientWidth || 1
      lags[index].forEach((lag) => (lag.at = clamp((lag.char as HTMLElement).offsetLeft / width)))
      gsap.fromTo(
        names[index].chars,
        { yPercent: -130 * direction, opacity: 0 },
        { yPercent: 0, opacity: 1, duration: 0.7, stagger: 0.035, ease: 'back.out(2.2)' },
      )
      gsap.fromTo(
        element.querySelectorAll('.step__num, p'),
        { opacity: 0, x: -24 },
        { opacity: 1, x: 0, duration: 0.5, stagger: 0.05, delay: 0.1, ease: 'power3.out' },
      )
    },
    (index, direction) => {
      const { element } = steps[index]
      gsap.killTweensOf([element, ...element.querySelectorAll('*')])
      gsap.to(names[index].chars, { yPercent: 130 * direction, opacity: 0, duration: 0.3, stagger: 0.015, ease: 'power2.in' })
      gsap.to(element.querySelectorAll('.step__num, p'), { opacity: 0, duration: 0.2 })
    },
  )

  /** Whether each face shows its colour instead of a photo. */
  function solid(front: number, back: number) {
    uniforms.uSolidA.value = front
    uniforms.uSolidB.value = back
  }

  function frame({ phase, travel, dt }: FrameState) {
    const { flood, drain, change } = phase
    const seconds = dt / 1000
    clock += dt
    record(travel)

    // The blind of cobalt behind the plate.
    const drop = clamp(flood / 0.6)
    const fall = clamp((drain - 0.5) / 0.5)
    background.uniforms.uDrop.value = drop
    background.uniforms.uFall.value = fall
    context.setInk(smoothstep(0.04, 0.14, drop) * (1 - smoothstep(0.02, 0.1, fall)))

    // What the slices show front and back, and how far through their flip they are.
    let t = 0
    let fallSlices = 0
    if (flood < 1) {
      // From plain cobalt to the first photo.
      t = clamp((flood - 0.62) / 0.38)
      solid(1, 0)
      uniforms.uMapB.value = photos[0].texture
      coverWindow(uniforms.uWinB.value, box, photos[0])
    } else if (drain > 0) {
      // From the last photo to paper, then the slices fall away.
      const last = photos.length - 1
      t = clamp(drain / 0.45)
      fallSlices = clamp((drain - 0.4) / 0.45)
      solid(0, 1)
      uniforms.uMapA.value = photos[last].texture
      coverWindow(uniforms.uWinA.value, box, photos[last])
    } else if (change.from >= 0) {
      t = change.t
      solid(0, 0)
      uniforms.uMapA.value = photos[change.from].texture
      uniforms.uMapB.value = photos[change.from + 1].texture
      coverWindow(uniforms.uWinA.value, box, photos[change.from])
      coverWindow(uniforms.uWinB.value, box, photos[change.from + 1])
    } else {
      solid(0, 0)
      uniforms.uMapA.value = photos[phase.step].texture
      coverWindow(uniforms.uWinA.value, box, photos[phase.step])
    }
    slices.visible = drop > 0.6

    // Each slice: where the scroll was when it last looked, sprung, plus the pointer's tear.
    const pointerOver = pointer.active && pointer.y > box.top && pointer.y < box.top + box.height
    const sigma = box.width * 0.08
    const limit = box.height * 0.6
    const substeps = Math.max(1, Math.ceil(seconds / 0.008))
    for (let i = 0; i < count; i++) {
      const delay = (i / (count - 1)) * DELAY
      const target = clamp((travel - travelAt(clock - delay)) * 0.85, -limit, limit)
      if (pointerOver) {
        const x = box.left + ((i + 0.5) / count) * box.width
        const g = Math.exp(-(((x - pointer.x) / sigma) ** 2))
        speed[i] += (pointer.vx * 9 + pointer.vy * 3) * g * seconds * (i % 2 ? 1 : -0.6)
      }
      for (let s = 0; s < substeps; s++) {
        const h = seconds / substeps
        speed[i] += (STIFFNESS * (target - position[i]) - DAMPING * speed[i]) * h
        position[i] += speed[i] * h
      }
      position[i] = clamp(position[i], -limit * 1.4, limit * 1.4)
      // The flip runs along a wave from left to right.
      const flip = inOut(clamp(t * (1 + STAGGER) - STAGGER * order[i]))
      angles.array[i] = flip * Math.PI
      const falling = easeIn(clamp(fallSlices * (1 + STAGGER) - STAGGER * order[i]))
      offsets.array[i] = position[i] + falling * gl.height * 1.2
      stretches.array[i] = 1 + Math.min(Math.abs(speed[i]) / Math.max(gl.height, 1) * 0.45, 0.9)
    }
    offsets.needsUpdate = true
    stretches.needsUpdate = true
    angles.needsUpdate = true

    // Letters lag like the slices: the further right, the later they see the scroll.
    const shown = textStep(flood, drain, phase.step)
    text.show(shown)
    if (shown >= 0) {
      for (const lag of lags[shown]) {
        lag.set(clamp((travel - travelAt(clock - lag.at * DELAY)) * 0.25, -80, 80))
      }
    }

    gl.renderer.render(scene, camera)
  }

  return {
    frame,
    resize,
    destroy() {
      text.destroy()
      names.forEach((split) => split.revert())
      plane.dispose()
      geometry.dispose()
      background.dispose()
      backdrop.geometry.dispose()
      ;(slices.material as THREE.Material).dispose()
      disposePhotos()
    },
  }
}
