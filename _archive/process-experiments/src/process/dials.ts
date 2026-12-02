import gsap from 'gsap'
import * as THREE from 'three'
import { GLSL, rawColor } from '../work/gl.ts'
import { approach, clamp, smoothstep } from '../work/math.ts'
import {
  COBALT,
  PAPER,
  PROCESS_GLSL,
  SCREEN_VERTEX,
  coverWindow,
  flashGate,
  hudElement,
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
 * Exposure dials. Each step opens on a photo ruined by one camera setting, and
 * scrolling turns the dial stop by stop until the exposure is right. Cobalt
 * arrives and leaves through a seven-bladed aperture.
 */

/** One scale per step, from the ruined setting to the right one. */
const SCALES = [
  { setting: 'Aperture', values: ['f/1.2', 'f/1.4', 'f/2', 'f/2.8', 'f/4', 'f/5.6', 'f/8'] },
  { setting: 'Shutter', values: ['1/4', '1/8', '1/15', '1/30', '1/60', '1/125', '1/250', '1/500', '1/1000'] },
  { setting: 'ISO', values: ['102400', '51200', '25600', '12800', '6400', '3200', '1600', '800', '400', '200', '100'] },
  { setting: 'Exposure', values: ['+3', '+2⅔', '+2⅓', '+2', '+1⅔', '+1⅓', '+1', '+⅔', '+⅓', '±0'] },
]

const BLADES = 7

const fragmentShader = /* glsl */ `
uniform sampler2D uMap;
uniform vec4 uWin;
uniform vec2 uView;
uniform vec4 uPlate;
uniform float uKind;
uniform float uWreck;
uniform vec3 uSpot;
uniform float uSpotOn;
uniform float uFlash;
uniform float uFloodR;
uniform float uPlateR;
uniform float uRot;
uniform float uRim;
uniform vec3 uCobalt;
uniform vec3 uPaper;
uniform float uTime;
uniform vec2 uShake;
uniform float uZoom;
uniform float uScale;
varying vec2 vScreen;
${GLSL}
${PROCESS_GLSL}

void main() {
  vec2 px = vec2(vScreen.x, 1.0 - vScreen.y) * uView;
  vec2 centre = uPlate.xy + uPlate.zw * 0.5;
  vec2 p = px - centre;

  // Cobalt arrives through the blades; their edge burns white as light spills past.
  float flood = polygon(p, uFloodR, ${BLADES}.0, uRot);
  vec3 color = mix(uPaper, uCobalt, 1.0 - smoothstep(-1.0, 1.0, flood));
  float rim = exp(-abs(flood) / 22.0) * uRim;

  // The photo shows through a second, smaller aperture inside the plate.
  vec2 local = (px - uPlate.xy) / uPlate.zw;
  float plate = rounded(local, uPlate.zw, 10.0);
  float open = 1.0 - smoothstep(-1.0, 1.0, polygon(p, uPlateR, ${BLADES}.0, -uRot * 0.7));
  float mask = plate * open;

  // The metering spot previews the right exposure under the pointer.
  float spotDistance = length(px - uSpot.xy);
  float spot = uSpotOn * (1.0 - smoothstep(uSpot.z * 0.5, uSpot.z, spotDistance));
  float wreck = uWreck * (1.0 - spot);

  vec2 zoomed = (local - 0.5) / uZoom + 0.5 + uShake / uPlate.zw;
  vec2 uv = photoUv(uWin, zoomed);
  // Texture uv per CSS pixel; y is flipped for the texture.
  vec2 perPx = uWin.zw / uPlate.zw / uZoom;
  vec3 photo;
  if (uKind < 0.5) {
    // Aperture: wide open, everything melts into discs and the highlights bloom.
    float r = wreck * 48.0 * uScale;
    photo = soften(uMap, uv, r * perPx, vec2(0.0), log2(1.0 + r * 0.3));
    photo += smoothstep(0.5, 1.0, luma(photo)) * wreck * 0.6;
  } else if (uKind < 1.5) {
    // Shutter: a slow shutter drags the scene sideways, and a second exposure ghosts it.
    vec2 motion = vec2(130.0, -20.0) * wreck * uScale * perPx;
    vec3 a = soften(uMap, uv, vec2(0.0), motion, log2(1.0 + wreck * 14.0));
    vec2 ghostUv = uv + vec2(44.0, 12.0) * wreck * uScale * perPx;
    vec3 b = soften(uMap, ghostUv, vec2(0.0), motion * 0.6, log2(1.0 + wreck * 9.0));
    photo = mix(a, b, 0.45 * smoothstep(0.0, 0.25, wreck));
  } else if (uKind < 2.5) {
    // ISO: the sensor pushed until the noise is most of the picture.
    photo = soften(uMap, uv, vec2(0.0), vec2(0.0), 0.0);
    float cell = mix(1.0, 3.0, wreck) * uScale;
    vec2 g = floor(px / cell) + floor(uTime * 24.0) * 17.0;
    float n = hash12(g) - 0.5;
    vec3 chroma = hash32(g + 3.7) - 0.5;
    photo = pow(max(photo, 0.0), vec3(1.0 + wreck)) * (1.0 - wreck * 0.22);
    photo = mix(photo, vec3(luma(photo)), wreck * 0.35);
    photo += (n * 0.95 + chroma * 0.7) * wreck * 0.62;
  } else {
    // Exposure: three stops over. A soft shoulder keeps a ghost of the picture in the glare.
    photo = soften(uMap, uv, vec2(0.0), vec2(0.0), 0.0);
    vec3 over = 1.0 - exp(-photo * exp2(wreck * 3.0) * 1.15);
    over = mix(over, vec3(luma(over)), wreck * 0.35) + smoothstep(0.6, 1.0, wreck) * 0.08;
    photo = mix(photo, min(over, vec3(1.0)), smoothstep(0.0, 0.15, wreck));
  }

  // A thin ring marks the spot.
  float ring = (1.0 - smoothstep(0.6, 1.6, abs(spotDistance - uSpot.z))) * uSpotOn * 0.8;
  photo = mix(photo, vec3(1.0), ring);

  color = mix(color, photo, mask);
  color = mix(color, vec3(1.0), clamp(rim, 0.0, 1.0) * 0.85);
  color = mix(color, vec3(1.0), uFlash);
  gl_FragColor = vec4(color, 1.0);
}`

export default function createDials(context: Context): Version {
  const { gl, steps, plate, stage, pointer, coarse } = context
  const { photos, dispose: disposePhotos } = loadPhotos(gl, steps, coarse)

  const uniforms = {
    uMap: { value: photos[0].texture as THREE.Texture },
    uWin: { value: new THREE.Vector4(0, 0, 1, 1) },
    uView: { value: new THREE.Vector2() },
    uPlate: { value: new THREE.Vector4() },
    uKind: { value: 0 },
    uWreck: { value: 1 },
    uSpot: { value: new THREE.Vector3(0, 0, coarse ? 70 : 120) },
    uSpotOn: { value: 0 },
    uFlash: { value: 0 },
    uFloodR: { value: 0 },
    uPlateR: { value: 0 },
    uRot: { value: 0 },
    uRim: { value: 0 },
    uCobalt: { value: rawColor(COBALT) },
    uPaper: { value: rawColor(PAPER) },
    uTime: { value: 0 },
    uShake: { value: new THREE.Vector2() },
    uZoom: { value: 1 },
    uScale: { value: coarse ? 0.6 : 1 },
  }
  const material = new THREE.ShaderMaterial({ uniforms, vertexShader: SCREEN_VERTEX, fragmentShader })
  const scene = new THREE.Scene()
  scene.add(screenQuad(material))
  const camera = new THREE.Camera()

  // The dial: a readout, the setting's name, and a scale that slides under a fixed index.
  const dial = hudElement(
    context,
    'dial',
    `<p class="dial__setting hud-label"></p>
     <p class="dial__readout readout"></p>
     <div class="dial__track"><div class="dial__whip"></div><span class="dial__index"></span></div>`,
  )
  const settingLabel = dial.querySelector<HTMLElement>('.dial__setting')!
  const readout = dial.querySelector<HTMLElement>('.dial__readout')!
  const track = dial.querySelector<HTMLElement>('.dial__track')!
  const whip = dial.querySelector<HTMLElement>('.dial__whip')!
  const scales = SCALES.map(({ values }) => {
    const scale = document.createElement('div')
    scale.className = 'dial__scale'
    scale.innerHTML = values.map((value) => `<span>${value}</span>`).join('')
    whip.append(scale)
    return scale
  })

  const names = splitNames(steps)
  const text = stepSwitch(
    steps,
    (index, direction) => {
      const { element } = steps[index]
      gsap.killTweensOf([element, ...element.querySelectorAll('*')])
      gsap.set(element, { opacity: 1, filter: 'none', y: 0 })
      // The name pulls into focus a letter at a time.
      gsap.fromTo(
        names[index].chars,
        { opacity: 0, filter: 'blur(14px)', yPercent: 50 * direction, scaleX: 1.6 },
        { opacity: 1, filter: 'blur(0px)', yPercent: 0, scaleX: 1, duration: 0.75, stagger: 0.03, ease: 'expo.out' },
      )
      gsap.fromTo(
        element.querySelectorAll('.step__num, p'),
        { opacity: 0, y: 18 * direction },
        { opacity: 1, y: 0, duration: 0.6, stagger: 0.06, delay: 0.12, ease: 'power3.out' },
      )
    },
    (index, direction) => {
      const { element } = steps[index]
      gsap.killTweensOf([element, ...element.querySelectorAll('*')])
      gsap.to(element, { opacity: 0, filter: 'blur(10px)', y: -24 * direction, duration: 0.28, ease: 'power2.in' })
    },
  )

  let box = rectIn(plate, stage)
  const stop = coarse ? 64 : 104
  /** How far the blades must open to clear the farthest screen corner. */
  let reach = 0
  function resize() {
    box = rectIn(plate, stage)
    const cx = box.left + box.width / 2
    const cy = box.top + box.height / 2
    reach = Math.hypot(Math.max(cx, gl.width - cx), Math.max(cy, gl.height - cy)) + 40
    uniforms.uView.value.set(gl.width, gl.height)
    uniforms.uPlate.value.set(box.left, box.top, box.width, box.height)
    scales.forEach((scale) => scale.style.setProperty('--stop', `${stop}px`))
  }
  resize()

  const allow = flashGate()
  const flash = { value: 0 }
  let step = -1
  let readoutText = ''
  const spot = { x: box.left + box.width / 2, y: box.top + box.height / 2, on: 0 }
  let shakeSeed = 0

  function frame({ phase, velocity, dt, time }: FrameState) {
    const { flood, drain, change } = phase

    // Cobalt opens out from the plate, and closes back into it at the end.
    const floodIn = inOut(clamp(flood / 0.7))
    const floodOut = inOut(clamp((drain - 0.3) / 0.7))
    uniforms.uFloodR.value = reach * floodIn * (1 - floodOut)
    const open = inOut(clamp((flood - 0.5) / 0.5)) * (1 - inOut(clamp(drain / 0.45)))
    uniforms.uPlateR.value = (Math.hypot(box.width, box.height) / 2 / Math.cos(Math.PI / BLADES) + 6) * open
    uniforms.uRot.value = (1 - floodIn) * 1.4 + floodOut * 1.4 + (1 - open) * 0.9
    uniforms.uRim.value = Math.sin(Math.PI * floodIn) + Math.sin(Math.PI * floodOut)
    context.setInk(smoothstep(0.45, 0.75, floodIn) * (1 - smoothstep(0.4, 0.8, floodOut)))

    // The current step: a hard flash marks each click to the next setting.
    if (phase.step !== step) {
      const crossed = step >= 0 && change.from >= 0
      step = phase.step
      uniforms.uKind.value = step
      uniforms.uMap.value = photos[step].texture
      scales.forEach((scale, i) => scale.classList.toggle('is-shown', i === step))
      settingLabel.textContent = SCALES[step].setting
      if (crossed && allow()) gsap.fromTo(flash, { value: 0.82 }, { value: 0, duration: 0.5, ease: 'power2.out' })
      if (crossed) {
        gsap.fromTo(whip, { x: (change.t >= 0.5 ? 1 : -1) * stop * 3 }, { x: 0, duration: 0.9, ease: 'elastic.out(1, 0.45)' })
      }
    }
    // The texture may have arrived since the step began.
    uniforms.uMap.value = photos[step].texture

    // Turning the dial: stop by stop, each click landing with a small detent.
    const { values } = SCALES[step]
    const last = values.length - 1
    const position = phase.settle * last
    const detent = Math.floor(position) + smoothstep(0.55, 1, position - Math.floor(position))
    uniforms.uWreck.value = 1 - detent / last
    const scaleX = track.clientWidth / 2 - (detent + 0.5) * stop
    const skew = clamp(-velocity * 7, -28, 28)
    scales[step].style.transform = `translateX(${scaleX.toFixed(1)}px) skewX(${skew.toFixed(1)}deg)`
    const value = values[Math.round(detent)]
    if (value !== readoutText) {
      readoutText = value
      readout.textContent = value
    }

    // Before the click the frame shakes and pushes in; after it, the new photo settles back.
    const before = change.from >= 0 && change.t < 0.5 ? change.t * 2 : 0
    const after = change.from >= 0 && change.t >= 0.5 ? 2 - change.t * 2 : 0
    shakeSeed += dt
    const shake = (before * 7 + Math.min(Math.abs(velocity), 4) * 1.6) * (coarse ? 0.6 : 1)
    uniforms.uShake.value.set(Math.sin(shakeSeed * 0.091) * shake, Math.cos(shakeSeed * 0.077) * shake)
    uniforms.uZoom.value = 1 + before * 0.08 + after * 0.12

    const photo = photos[step]
    coverWindow(uniforms.uWin.value, box, photo)

    // The metering spot follows the pointer over the plate.
    const over =
      pointer.active &&
      pointer.x > box.left &&
      pointer.x < box.left + box.width &&
      pointer.y > box.top &&
      pointer.y < box.top + box.height
    const k = approach(dt, 70)
    if (over) {
      spot.x += (pointer.x - spot.x) * k
      spot.y += (pointer.y - spot.y) * k
    }
    spot.on += ((over && open > 0.9 ? 1 : 0) - spot.on) * approach(dt, 140)
    uniforms.uSpot.value.x = spot.x
    uniforms.uSpot.value.y = spot.y
    uniforms.uSpotOn.value = spot.on

    uniforms.uFlash.value = flash.value
    uniforms.uTime.value = time
    text.show(textStep(flood, drain, step))
    dial.style.opacity = String(smoothstep(0.75, 1, flood) * (1 - smoothstep(0, 0.35, drain)))

    gl.renderer.render(scene, camera)
  }

  return {
    frame,
    resize,
    destroy() {
      gsap.killTweensOf([flash, whip])
      text.destroy()
      names.forEach((split) => split.revert())
      dial.remove()
      scene.traverse((object) => {
        if (object instanceof THREE.Mesh) object.geometry.dispose()
      })
      material.dispose()
      disposePhotos()
    },
  }
}
