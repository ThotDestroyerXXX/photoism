import * as THREE from 'three'
import { rawColor } from '../work/gl.ts'
import { approach, clamp, smoothstep } from '../work/math.ts'
import {
  COBALT,
  INK,
  PAPER,
  PROCESS_GLSL,
  SCREEN_VERTEX,
  coverWindow,
  easeIn,
  hudElement,
  inOut,
  loadPhotos,
  pad,
  rectIn,
  screenQuad,
} from './common.ts'
import type { Context, FrameState, Version } from './version.ts'

/**
 * Shutter curtains. The photo sits in a sensor window on a cobalt body, and
 * each step is exposed by a focal-plane shutter: an ink curtain and a cobalt
 * one run down the window, and the next photo is burnt in through the slit
 * behind them. Scrolling fast bends the picture like a rolling shutter.
 */

/** Shutter speed shown while each step holds, and while the curtains run. */
const SPEEDS = ['1/125', '1/1000', '1/60', '1/250']
const FAST = '1/8000'

const fragmentShader = /* glsl */ `
uniform sampler2D uMapA;
uniform sampler2D uMapB;
uniform vec4 uWinA;
uniform vec4 uWinB;
uniform float uSolidA;
uniform vec2 uView;
uniform vec4 uPlate;
uniform float uBody;
uniform float uSensor;
uniform float uLead;
uniform float uLean;
uniform float uTime;
uniform vec2 uBow;
uniform vec3 uCobalt;
uniform vec3 uPaper;
uniform vec3 uInk;
varying vec2 vScreen;
${PROCESS_GLSL}

/** Thin lighter lines across a curtain, one per blade. */
float blades(float y, float height) {
  float f = fract(y / height);
  return 1.0 - smoothstep(0.0, 1.5, min(f, 1.0 - f) * height);
}

void main() {
  vec2 px = vec2(vScreen.x, 1.0 - vScreen.y) * uView;
  vec3 color = mix(uPaper, uCobalt, uBody);

  vec2 local = px - uPlate.xy;
  vec2 size = uPlate.zw;
  float inside = 1.0 - smoothstep(-1.0, 1.0, box(local - size * 0.5, size * 0.5, 6.0));
  inside *= uSensor;

  // The curtains bow toward the pointer.
  float bow = uBow.y * exp(-pow((local.x - uBow.x) / (size.x * 0.22), 2.0));
  float lead = uLead + bow;
  float inkH = size.y * 0.2;
  float cobaltH = size.y * 0.11;
  float slit = lead - inkH - cobaltH;

  // Rolling shutter: each row is read a moment later, so speed bends the picture.
  float row = local.y / size.y - 0.5;
  float wobble = sin(local.y * 0.035 + uTime * 11.0) * abs(uLean) * 0.012;
  float dx = uLean * row * 0.32 + wobble;
  vec2 uvLocal = local / size + vec2(dx, 0.0);

  vec3 a = mix(texture2D(uMapA, photoUv(uWinA, uvLocal)).rgb, uInk, uSolidA);
  vec3 b = texture2D(uMapB, photoUv(uWinB, uvLocal)).rgb;
  // Just behind the slit the new photo is burnt in, settling as the slit moves on.
  float burn = (1.0 - smoothstep(0.0, size.y * 0.3, slit - local.y)) * step(local.y, slit);
  b = min(b * (1.0 + burn * 3.0) + burn * 0.25, vec3(1.0));
  // The leading curtain throws a shadow on the old picture.
  a *= 1.0 - 0.55 * exp(-max(local.y - lead, 0.0) / 18.0) * step(lead, local.y) * smoothstep(0.0, 20.0, lead);

  vec3 sensor = local.y < slit ? b : (local.y > lead ? a : vec3(0.0));
  if (local.y >= slit && local.y <= lead) {
    bool isInk = local.y > lead - inkH;
    float top = isInk ? lead - inkH : slit;
    float h = isInk ? inkH : cobaltH;
    vec3 base = isInk ? uInk : uCobalt * 0.82;
    sensor = base + blades(local.y - top, h / 4.0) * (isInk ? 0.07 : 0.1);
  }

  color = mix(color, sensor, inside);
  gl_FragColor = vec4(color, 1.0);
}`

export default function createCurtains(context: Context): Version {
  const { gl, steps, plate, stage, pointer, coarse, root } = context
  const { photos, dispose: disposePhotos } = loadPhotos(gl, steps, coarse)

  const uniforms = {
    uMapA: { value: photos[0].texture as THREE.Texture },
    uMapB: { value: photos[0].texture as THREE.Texture },
    uWinA: { value: new THREE.Vector4(0, 0, 1, 1) },
    uWinB: { value: new THREE.Vector4(0, 0, 1, 1) },
    uSolidA: { value: 1 },
    uView: { value: new THREE.Vector2() },
    uPlate: { value: new THREE.Vector4() },
    uBody: { value: 0 },
    uSensor: { value: 0 },
    uLead: { value: 0 },
    uLean: { value: 0 },
    uTime: { value: 0 },
    uBow: { value: new THREE.Vector2() },
    uCobalt: { value: rawColor(COBALT) },
    uPaper: { value: rawColor(PAPER) },
    uInk: { value: rawColor(INK) },
  }
  const material = new THREE.ShaderMaterial({ uniforms, vertexShader: SCREEN_VERTEX, fragmentShader })
  const scene = new THREE.Scene()
  scene.add(screenQuad(material))
  const camera = new THREE.Camera()

  // Full-screen curtains in the page itself, so the closing one covers the text too.
  const opening = document.createElement('div')
  opening.className = 'curtain curtain--cobalt'
  const closing = document.createElement('div')
  closing.className = 'curtain curtain--paper'
  for (const curtain of [opening, closing]) {
    curtain.setAttribute('aria-hidden', 'true')
    stage.append(curtain)
  }

  const hud = hudElement(
    context,
    'shutter-hud',
    `<p class="shutter-hud__label hud-label">Shutter</p>
     <p class="shutter-hud__speed readout"></p>
     <p class="shutter-hud__frame"></p>`,
  )
  const speedLabel = hud.querySelector<HTMLElement>('.shutter-hud__speed')!
  const frameLabel = hud.querySelector<HTMLElement>('.shutter-hud__frame')!

  let box = rectIn(plate, stage)
  let head = rectIn(root.querySelector<HTMLElement>('.process__head')!, stage)
  function resize() {
    box = rectIn(plate, stage)
    head = rectIn(root.querySelector<HTMLElement>('.process__head')!, stage)
    uniforms.uView.value.set(gl.width, gl.height)
    uniforms.uPlate.value.set(box.left, box.top, box.width, box.height)
  }
  resize()

  let lean = 0
  const bow = { x: 0, amount: 0 }
  let shownSpeed = ''
  let shownFrame = ''
  const clips = steps.map(() => '')
  const shows = steps.map(() => '')

  /** Shows a step's text between two fractions of its height, top and bottom. */
  function reveal(index: number, from: number, to: number) {
    const { element } = steps[index]
    const visible = to - from > 0.001
    const opacity = visible ? '1' : '0'
    if (shows[index] !== opacity) {
      shows[index] = opacity
      element.style.opacity = opacity
    }
    const clip = visible ? `inset(${(from * 100).toFixed(2)}% 0 ${((1 - to) * 100).toFixed(2)}% 0)` : ''
    if (clips[index] !== clip) {
      clips[index] = clip
      element.style.clipPath = clip
    }
  }

  function frame({ phase, velocity, travel, dt, time }: FrameState) {
    const { flood, drain, change } = phase
    const travelH = gl.height * 1.15

    // Cobalt slams down over the page, then the sensor window appears, closed.
    const down = easeIn(clamp(flood / 0.55))
    opening.style.transform = `translateY(${((down - 1) * 100).toFixed(2)}%)`
    opening.style.visibility = down > 0 && down < 1 ? 'visible' : 'hidden'
    uniforms.uBody.value = down >= 1 ? 1 : 0
    const coverFlood = (down * travelH - head.top) / head.height
    // At the end a paper curtain closes over everything.
    const shut = easeIn(clamp(drain / 0.85))
    closing.style.transform = `translateY(${((shut - 1) * 100).toFixed(2)}%)`
    closing.style.visibility = shut > 0 ? 'visible' : 'hidden'
    const coverDrain = (shut * travelH - head.top) / head.height
    context.setInk(clamp(coverFlood) * (1 - clamp(coverDrain)))
    uniforms.uSensor.value = smoothstep(0.55, 0.68, flood)

    // Which pictures the shutter is between, and where its curtains are.
    const span = box.height * 1.31
    let t = 0
    if (flood < 1) {
      // The first exposure: from a closed shutter to the first photo.
      t = inOut(clamp((flood - 0.68) / 0.32))
      uniforms.uSolidA.value = 1
      uniforms.uMapB.value = photos[0].texture
      coverWindow(uniforms.uWinB.value, box, photos[0])
    } else if (change.from >= 0) {
      t = inOut(change.t)
      uniforms.uSolidA.value = 0
      uniforms.uMapA.value = photos[change.from].texture
      uniforms.uMapB.value = photos[change.from + 1].texture
      coverWindow(uniforms.uWinA.value, box, photos[change.from])
      coverWindow(uniforms.uWinB.value, box, photos[change.from + 1])
    } else {
      uniforms.uSolidA.value = 0
      uniforms.uMapA.value = photos[phase.step].texture
      coverWindow(uniforms.uWinA.value, box, photos[phase.step])
    }
    const lead = t * span
    uniforms.uLead.value = lead

    // Rolling-shutter lean from scroll speed and sideways pointer speed.
    const push = clamp(velocity * 0.2 + (pointer.active ? pointer.vx / 5000 : 0), -0.7, 0.7)
    lean += (push - lean) * approach(dt, 60)
    uniforms.uLean.value = lean
    uniforms.uTime.value = time

    // The curtains bow toward the pointer over the window.
    const over = pointer.active && pointer.x > box.left && pointer.x < box.left + box.width
    bow.x += ((over ? pointer.x - box.left : bow.x) - bow.x) * approach(dt, 50)
    bow.amount += ((over ? box.height * 0.09 : 0) - bow.amount) * approach(dt, 120)
    uniforms.uBow.value.set(bow.x, bow.amount)

    // Text is uncovered by the same curtains: the old step goes as the ink passes it,
    // the new one appears behind the slit.
    const slitShare = clamp((lead - box.height * 0.31) / box.height)
    const leadShare = clamp(lead / box.height)
    const textOn = drain < 1 && flood >= 0.68
    for (let i = 0; i < steps.length; i++) {
      let from = 0
      let to = 0
      if (textOn) {
        if (flood < 1) {
          if (i === 0) to = slitShare
        } else if (change.from >= 0) {
          if (i === change.from) {
            from = leadShare
            to = 1
          } else if (i === change.from + 1) {
            to = slitShare
          }
        } else if (i === phase.step) {
          to = 1
        }
      }
      reveal(i, from, to)
    }

    // The speed readout jumps to the shutter's top speed while it runs; the frame counter races with scroll.
    const running = t > 0 && t < 1
    const speed = running ? FAST : SPEEDS[phase.step]
    if (speed !== shownSpeed) {
      shownSpeed = speed
      speedLabel.textContent = speed
    }
    const counter = `FR ${pad(Math.max(0, Math.floor(travel / 9)) % 10000, 4)}`
    if (counter !== shownFrame) {
      shownFrame = counter
      frameLabel.textContent = counter
    }
    hud.style.opacity = String(smoothstep(0.6, 0.9, flood))
    hud.style.transform = `skewX(${(-lean * 14).toFixed(2)}deg)`

    gl.renderer.render(scene, camera)
  }

  return {
    frame,
    resize,
    destroy() {
      opening.remove()
      closing.remove()
      hud.remove()
      steps.forEach(({ element }) => {
        element.style.removeProperty('opacity')
        element.style.removeProperty('clip-path')
      })
      scene.traverse((object) => {
        if (object instanceof THREE.Mesh) object.geometry.dispose()
      })
      material.dispose()
      disposePhotos()
    },
  }
}
