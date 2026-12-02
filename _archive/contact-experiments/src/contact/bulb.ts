import gsap from 'gsap'
import * as THREE from 'three'
import { rawColor } from '../work/gl.ts'
import { clamp, lerp, smoothstep, type Box } from '../work/math.ts'
import {
  COBALT,
  PAPER,
  PROCESS_GLSL,
  SCREEN_VERTEX,
  boxIn,
  createTextMask,
  flashGate,
  hint,
  hudElement,
  kick,
  pad,
  screenQuad,
} from './common.ts'
import { beatOf } from './phase.ts'
import type { ContactVersion, Context, FrameState, Landing } from './version.ts'

/**
 * Bulb mode. The shutter stays open and the screen is the sensor: every light
 * that moves across it leaves a trail that fades slowly, and "Your turn." is
 * exposed wherever light has fallen. The visitor paints with the pointer; each
 * beat adds a light (a pen hatching over the words, two sweeping lights,
 * traffic streaks). Fast scrolling smears the exposure into a zoom burst. At
 * the end the shutter slams, the words come up in full and the form rises.
 */

const SEGMENTS = 24
const BEATS = 3

const simShader = /* glsl */ `
#define SEGMENTS ${SEGMENTS}
uniform sampler2D uPrev;
uniform vec2 uView;
uniform float uDecay;
uniform float uFloor;
uniform float uGain;
uniform float uZoom;
uniform vec2 uCenter;
uniform float uShift;
uniform vec4 uSeg[SEGMENTS];
uniform vec4 uStyle[SEGMENTS];
uniform int uCount;
uniform vec3 uCobalt;
varying vec2 vScreen;

void main() {
  vec2 uv = vScreen;
  // Fast scrolling pulls the old exposure out from the centre and up the frame: a zoom burst.
  vec2 src = uCenter + (uv - uCenter) * (1.0 - uZoom) + vec2(0.0, uShift);
  vec3 e = texture2D(uPrev, src).rgb;
  e = max(e * uDecay - uFloor, 0.0);
  vec2 px = vec2(uv.x, 1.0 - uv.y) * uView;
  vec3 halo = uCobalt * 1.7 + 0.06;
  for (int i = 0; i < SEGMENTS; i++) {
    if (i >= uCount) break;
    vec4 s = uSeg[i];
    vec4 st = uStyle[i];
    vec2 pa = px - s.xy;
    vec2 ba = s.zw - s.xy;
    float h = clamp(dot(pa, ba) / max(dot(ba, ba), 0.0001), 0.0, 1.0);
    vec2 q = pa - ba * h;
    float d2 = dot(q, q) / (st.x * st.x);
    float core = exp(-d2 * 9.0);
    float glow = exp(-d2 * 1.3);
    vec3 tint = mix(halo, vec3(1.7), st.z);
    e += (glow * halo * 0.4 + core * tint) * st.y * uGain;
  }
  gl_FragColor = vec4(e, 1.0);
}`

const displayShader = /* glsl */ `
uniform sampler2D uExposure;
uniform sampler2D uMask;
uniform vec2 uView;
uniform float uGain;
uniform float uOpen;
uniform float uDev;
uniform float uFlash;
uniform float uTime;
uniform vec3 uPaper;
varying vec2 vScreen;
${PROCESS_GLSL}

void main() {
  vec2 uv = vScreen;
  vec2 px = vec2(uv.x, 1.0 - uv.y) * uView;
  vec3 e = texture2D(uExposure, uv).rgb / uGain;

  // A film-like response: light rolls off into white where it is hottest.
  vec3 light = 1.0 - exp(-e * 1.3);
  float hot = 1.0 - exp(-dot(e, vec3(0.3333)) * 0.45);
  light = mix(light, vec3(1.0), hot * hot);

  // The words take light like a reflective sign: faint until something lights them.
  float m = texture2D(uMask, uv).r;
  float lit = 1.0 - exp(-dot(e, vec3(0.2126, 0.7152, 0.0722)) * 2.4);
  float text = m * clamp(0.07 + lit * 1.5 + uDev, 0.0, 1.0);

  vec3 sensor = vec3(0.027, 0.031, 0.043);
  vec3 color = sensor + light * (1.0 - sensor);
  color = max(color, vec3(text));
  color += (hash12(px + fract(uTime * 7.31) * 517.0) - 0.5) * 0.04;

  // The opening: the lights go out. The paper squeezes to a white-hot line, then to nothing.
  vec2 mid = uView * 0.5;
  float hh = mid.y * (1.0 - smoothstep(0.0, 0.62, uOpen));
  float hw = mid.x * (1.0 - smoothstep(0.6, 0.93, uOpen));
  hh = max(hh, hw > 0.5 ? 1.2 : 0.0);
  vec2 q = abs(px - mid) - vec2(hw, hh);
  float edge = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0);
  float paper = 1.0 - smoothstep(-0.75, 0.75, edge);
  float glow = exp(-max(edge, 0.0) / (5.0 + 40.0 * uOpen)) * smoothstep(0.02, 0.2, uOpen) * (1.0 - smoothstep(0.9, 1.0, uOpen));
  color = mix(color, mix(uPaper, vec3(1.0), smoothstep(0.35, 0.8, uOpen)), paper);
  color += glow * (1.0 - paper) * vec3(0.7, 0.8, 1.0) * 0.9;

  gl_FragColor = vec4(mix(color, vec3(1.0), uFlash), 1.0);
}`

interface Light {
  /** 0 to 1, tweened when its beat arrives or leaves. */
  power: number
  last: { x: number; y: number } | null
}

export default function createBulb(context: Context): ContactVersion {
  const { gl, stage, pointer, coarse, line } = context
  const { renderer } = gl
  const camera = new THREE.Camera()

  // Exposure lives in two half-resolution targets, read one and write the other each frame.
  const floating = renderer.extensions.has('EXT_color_buffer_float') || renderer.extensions.has('EXT_color_buffer_half_float')
  const scale = coarse ? 0.35 : 0.5
  const makeTarget = () =>
    new THREE.WebGLRenderTarget(2, 2, {
      type: floating ? THREE.HalfFloatType : THREE.UnsignedByteType,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: false,
    })
  let read = makeTarget()
  let write = makeTarget()
  // 8-bit targets have no headroom: store a quarter, and fade by at least one step a frame.
  const gain = floating ? 1 : 0.25

  const segments = Array.from({ length: SEGMENTS }, () => new THREE.Vector4())
  const styles = Array.from({ length: SEGMENTS }, () => new THREE.Vector4())
  const simUniforms = {
    uPrev: { value: read.texture as THREE.Texture },
    uView: { value: new THREE.Vector2() },
    uDecay: { value: 1 },
    uFloor: { value: floating ? 0.0004 : 1.5 / 255 },
    uGain: { value: gain },
    uZoom: { value: 0 },
    uCenter: { value: new THREE.Vector2(0.5, 0.5) },
    uShift: { value: 0 },
    uSeg: { value: segments },
    uStyle: { value: styles },
    uCount: { value: 0 },
    uCobalt: { value: rawColor(COBALT) },
  }
  const simMaterial = new THREE.ShaderMaterial({ uniforms: simUniforms, vertexShader: SCREEN_VERTEX, fragmentShader: simShader })
  const simScene = new THREE.Scene()
  simScene.add(screenQuad(simMaterial))

  const mask = createTextMask(gl, stage)
  const uniforms = {
    uExposure: { value: write.texture as THREE.Texture },
    uMask: { value: mask.texture as THREE.Texture },
    uView: { value: new THREE.Vector2() },
    uGain: { value: gain },
    uOpen: { value: 0 },
    uDev: { value: 0 },
    uFlash: { value: 0 },
    uTime: { value: 0 },
    uPaper: { value: rawColor(PAPER) },
  }
  const material = new THREE.ShaderMaterial({ uniforms, vertexShader: SCREEN_VERTEX, fragmentShader: displayShader })
  const scene = new THREE.Scene()
  scene.add(screenQuad(material))

  // Readouts.
  const marks = hudElement(
    context,
    'bulb__hud',
    `<p class="chud chud--tl">Bulb ▸ <span class="bulb__state"><i class="chud__dot is-off"></i>Closed</span></p>
     <p class="chud chud--tr chud--big bulb__time">00:00.0</p>
     <p class="chud chud--tr chud--under">f/8 ▸ ISO 100 ▸ ND 3</p>
     <p class="chud chud--bl">${hint('Move to paint with light', 'Drag sideways to paint with light', coarse)}</p>
     <p class="chud chud--br bulb__count">Light 00 / ${pad(BEATS)}</p>`,
  )
  const state = marks.querySelector<HTMLElement>('.bulb__state')!
  const clock = marks.querySelector<HTMLElement>('.bulb__time')!
  const count = marks.querySelector<HTMLElement>('.bulb__count')!
  marks.style.opacity = '0'
  let shownState = ''
  let shownClock = ''
  let shownCount = ''

  // Lights: the visitor's, a pen that hatches over the words, two sweepers and three lanes of traffic.
  const hand: Light = { power: 1, last: null }
  const pen: Light = { power: 0, last: null }
  const sweepers: Light[] = [0, 1].map(() => ({ power: 0, last: null }))
  const lanes: (Light & { x: number })[] = [0, 1, 2].map((i) => ({ power: 0, last: null, x: i * 0.37 }))
  const beatLights = [[pen], sweepers, lanes]
  /** Lights that race across in a fraction of a second: a flare when a light arrives, the send flourish. */
  interface Swipe extends Light {
    from: { x: number; y: number }
    to: { x: number; y: number }
    t: number
    radius: number
  }
  const swipes: Swipe[] = []
  function swipe(from: { x: number; y: number }, to: { x: number; y: number }, radius: number, duration: number) {
    const item: Swipe = { power: 1, last: null, from, to, t: 0, radius }
    swipes.push(item)
    gsap.to(item, { t: 1, duration, ease: 'power2.out' })
  }

  /** A clean sensor: no light anywhere. */
  function clearSensor() {
    for (const target of [read, write]) {
      renderer.setRenderTarget(target)
      renderer.clear()
    }
    renderer.setRenderTarget(null)
    ;[hand, pen, ...sweepers, ...lanes].forEach((light) => (light.last = null))
  }

  let lineBox: Box = { left: 0, top: 0, width: 0, height: 0 }
  function resize() {
    read.setSize(Math.max(2, Math.round(gl.width * scale)), Math.max(2, Math.round(gl.height * scale)))
    write.setSize(read.width, read.height)
    clearSensor()
    simUniforms.uView.value.set(gl.width, gl.height)
    uniforms.uView.value.set(gl.width, gl.height)
    mask.begin()
    lineBox = mask.drawElement(line, '#fff')
    mask.commit()
  }
  resize()

  let used = 0
  /** Adds one capsule of light, from a light's last position to `to`. */
  function stroke(light: Light, to: { x: number; y: number }, radius: number, whiteness: number, power: number, dt: number) {
    const from = light.last ?? to
    light.last = { x: to.x, y: to.y }
    if (power <= 0.002 || used >= SEGMENTS) return
    const length = Math.hypot(to.x - from.x, to.y - from.y)
    // A light that dwells builds up slowly; one that streaks past leaves its trail in one go.
    const energy = lerp(0.03, 1.15, clamp(length / (radius * 1.5))) * (dt / 16.67) * power
    segments[used].set(from.x, from.y, to.x, to.y)
    styles[used].set(radius, energy, whiteness, 0)
    used++
  }

  // Beats.
  let beat = -1
  function setBeat(next: number, immediate: boolean) {
    if (next === beat) return
    const forward = next > beat
    beat = next
    beatLights.forEach((lights, i) => {
      const on = i <= beat
      lights.forEach((light) => {
        gsap.killTweensOf(light)
        if (immediate) light.power = on ? 1 : 0
        else gsap.to(light, { power: on ? 1 : 0, duration: on ? 0.5 : 0.3, ease: on ? 'power2.out' : 'power2.in' })
      })
    })
    if (!immediate && forward && beat >= 0) {
      // The new light arrives as a streak racing across the frame, and a jolt.
      const y = beat === 0 ? lineBox.top + lineBox.height * 0.55 : gl.height * (0.3 + beat * 0.2)
      const ltr = beat % 2 === 0
      swipe(
        { x: ltr ? -60 : gl.width + 60, y: y + 40 },
        { x: ltr ? gl.width + 60 : -60, y: y - 40 },
        coarse ? 10 : 14,
        0.4,
      )
      kick(stage, coarse ? 6 : 10)
    }
  }

  // The shutter.
  let open = false
  let seconds = 0
  let frozen = false
  let landed = false
  const allow = flashGate(500)

  function frame({ phase, velocity, dt, time }: FrameState) {
    used = 0
    uniforms.uTime.value = time
    uniforms.uOpen.value = smoothstep(0, 0.85, phase.open)
    // A fling that skips a beat lands on the right lights without playing each one in.
    const next = beatOf(phase, BEATS)
    if (!landed) setBeat(next, Math.abs(next - beat) > 1)

    const shutterOpen = phase.open > 0.35 && !landed
    if (phase.open <= 0) seconds = 0
    if (shutterOpen) seconds += dt / 1000
    if (shutterOpen !== open) {
      open = shutterOpen
      // Opening the shutter starts from a clean sensor.
      if (open && seconds < 0.05) clearSensor()
    }

    // The visitor's light, once the dark is in. A fast hand draws a thicker, hotter line.
    if (pointer.active && phase.open > 0.4) {
      const speed = Math.hypot(pointer.vx, pointer.vy)
      const radius = lerp(coarse ? 12 : 10, coarse ? 30 : 26, clamp(speed / 2600))
      stroke(hand, pointer, radius, clamp(speed / 3000) * 0.8, landed ? 0.5 : 1, dt)
    } else {
      hand.last = null
    }

    // The pen hatches back and forth over the words, slowly working across them.
    if (lineBox.width > 0) {
      const t = time * 0.85
      const at = {
        x: lineBox.left + lineBox.width * (0.5 - 0.52 * Math.cos(t)),
        y: lineBox.top + lineBox.height * (0.5 + 0.56 * Math.sin(time * 7.3)),
      }
      stroke(pen, at, coarse ? 9 : 12, 0.85, pen.power * (landed ? 0.25 : 1), dt)
    }

    // Two lights sweep wide loops across the whole frame.
    sweepers.forEach((light, i) => {
      const t = time * (1.15 + i * 0.35) + i * 2.4
      const at = {
        x: gl.width * (0.5 + 0.55 * Math.sin(t)),
        y: gl.height * (0.5 + 0.4 * Math.sin(t * 1.7 + i)),
      }
      stroke(light, at, coarse ? 14 : 20, 0.15, light.power * (landed ? 0 : 1), dt)
    })

    // Traffic: streaks race across the lower frame, faster with the scroll.
    lanes.forEach((lane, i) => {
      const before = lane.x
      lane.x += (dt / 1000) * (0.45 + i * 0.12 + Math.min(Math.abs(velocity), 4) * 0.5)
      if (lane.x > 1.25) {
        lane.x -= 1.5
        lane.last = null
      }
      if (lane.x < before) return
      const at = { x: gl.width * lane.x, y: gl.height * (0.68 + i * 0.09) }
      stroke(lane, at, coarse ? 6 : 8, 1, lane.power * (landed ? 0 : 1), dt)
    })

    for (let i = swipes.length - 1; i >= 0; i--) {
      const item = swipes[i]
      const at = { x: lerp(item.from.x, item.to.x, item.t), y: lerp(item.from.y, item.to.y, item.t) }
      stroke(item, at, item.radius, 1, 1, dt)
      if (item.t >= 1) swipes.splice(i, 1)
    }

    // Expose: decay, smear and add the new light. Frozen while the shutter slams.
    if (!frozen && phase.open > 0) {
      const frames = dt / 16.67
      simUniforms.uDecay.value = Math.pow(0.5, dt / 2500)
      simUniforms.uZoom.value = Math.min(Math.abs(velocity) * 0.009, 0.035) * frames
      simUniforms.uShift.value = -velocity * (dt / 1000) * 0.08
      simUniforms.uCount.value = used
      simUniforms.uPrev.value = read.texture
      renderer.setRenderTarget(write)
      renderer.render(simScene, camera)
      renderer.setRenderTarget(null)
      ;[read, write] = [write, read]
    }
    uniforms.uExposure.value = read.texture

    // Readouts.
    const stateText = open ? 'open' : 'closed'
    if (stateText !== shownState) {
      shownState = stateText
      state.innerHTML = open ? '<i class="chud__dot"></i>Open' : '<i class="chud__dot is-off"></i>Closed'
    }
    const tenths = Math.floor(seconds * 10)
    const clockText = `${pad(Math.floor(tenths / 600))}:${pad(Math.floor(tenths / 10) % 60)}.${tenths % 10}`
    if (clockText !== shownClock) clock.textContent = shownClock = clockText
    const countText = `Light ${pad(Math.max(0, beat + 1))} / ${pad(BEATS)}`
    if (countText !== shownCount) count.textContent = shownCount = countText
    marks.style.opacity = String(smoothstep(0.3, 0.8, phase.open) * (landed ? 0 : 1))

    renderer.render(scene, camera)
  }

  let landing: gsap.core.Timeline | undefined
  function land(on: boolean, immediate: boolean): Landing {
    landed = on
    landing?.kill()
    gsap.killTweensOf(uniforms.uDev)
    if (on) {
      context.stamp(seconds >= 0.1 ? `Bulb ▸ ${seconds.toFixed(1)} s` : `Bulb ▸ Closed`)
      setBeat(BEATS - 1, true)
    }
    if (immediate) {
      uniforms.uDev.value = on ? 1 : 0
      frozen = false
      return { delay: 0, enter: 'rise' }
    }
    if (!on) {
      frozen = false
      gsap.to(uniforms.uDev, { value: 0, duration: 0.3, ease: 'power2.in' })
      return { delay: 0, enter: 'rise' }
    }
    // The shutter slams: the exposure holds, burns once, and the words come up in full.
    frozen = true
    landing = gsap.timeline()
    if (allow()) landing.fromTo(uniforms.uFlash, { value: 0.5 }, { value: 0, duration: 0.55, ease: 'expo.out' }, 0)
    landing.add(kick(stage, coarse ? 10 : 16, 0.5), 0)
    landing.fromTo(uniforms.uDev, { value: 0 }, { value: 1, duration: 0.8, ease: 'power2.out' }, 0.08)
    landing.call(() => (frozen = false), [], 0.6)
    return { delay: 0.3, enter: 'rise' }
  }

  return {
    mood: 'dark',
    drawsLine: true,
    frame,
    land,
    send() {
      // A burst of light out of the send button.
      const button = context.card.querySelector('.booking__submit')
      if (!button) return
      const box = boxIn(button, stage)
      const x = box.left + box.width / 2
      const y = box.top + box.height / 2
      for (let i = 0; i < 12; i++) {
        const a = (i / 12) * Math.PI * 2 + Math.random() * 0.3
        const reach = 220 + Math.random() * 260
        swipe(
          { x: x + Math.cos(a) * 30, y: y + Math.sin(a) * 30 },
          { x: x + Math.cos(a) * reach, y: y + Math.sin(a) * reach },
          6,
          0.45,
        )
      }
      kick(stage, 6, 0.3)
    },
    resize,
    destroy() {
      landing?.kill()
      ;[hand, pen, ...sweepers, ...lanes, ...swipes].forEach((light) => gsap.killTweensOf(light))
      gsap.killTweensOf(uniforms.uDev)
      gsap.killTweensOf(uniforms.uFlash)
      marks.remove()
      ;[simScene, scene].forEach((s) =>
        s.traverse((object) => {
          if (object instanceof THREE.Mesh) object.geometry.dispose()
        }),
      )
      simMaterial.dispose()
      material.dispose()
      read.dispose()
      write.dispose()
      mask.dispose()
      context.stamp('')
    },
  }
}
