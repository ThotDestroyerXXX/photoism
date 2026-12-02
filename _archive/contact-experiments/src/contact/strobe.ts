import gsap from 'gsap'
import * as THREE from 'three'
import { rawColor } from '../work/gl.ts'
import { approach, clamp, lerp, smoothstep, type Box } from '../work/math.ts'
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
 * Strobe. A dark set with words standing a little off the backdrop, lit by one
 * lamp that follows the pointer, so their shadows swing round as it moves.
 * Each beat is a hard cut to the next word with the strobe firing; the last
 * word burns on as a cobalt afterimage. At the end a final flash lands "Your
 * turn." under a broad softbox and a pool of light opens on the form.
 */

const WORDS = ['Portraits.', 'Weddings.', 'Live.', 'You?']
/** Each word's key light: where it hangs (fractions of the frame), and its height (fractions of the short side). */
const KEYS = [
  { x: 0.22, y: 0.18, height: 0.5 },
  { x: 0.5, y: 0.08, height: 0.85 },
  { x: 0.66, y: 0.74, height: 0.3 },
  { x: 0.35, y: 0.7, height: 0.4 },
]

const fragmentShader = /* glsl */ `
uniform sampler2D uMaskA;
uniform sampler2D uMaskB;
uniform vec3 uWordA;
uniform vec2 uWordB;
uniform vec3 uGhostA;
uniform vec2 uGhostB;
uniform float uGhost;
uniform vec2 uView;
uniform vec2 uLight;
uniform float uHeight;
uniform float uLift;
uniform float uModel;
uniform float uStrobe;
uniform float uSoft;
uniform vec2 uPool;
uniform float uPoolPower;
uniform float uSet;
uniform float uTime;
uniform vec3 uPaper;
uniform vec3 uCobalt;
varying vec2 vScreen;
${PROCESS_GLSL}

vec2 toUv(vec2 px) {
  return vec2(px.x / uView.x, 1.0 - px.y / uView.y);
}
/** How much of a word covers a point. lod above 0 reads a blurred copy. */
float word(vec2 px, float lod) {
  vec2 uv = toUv(px);
  vec4 a = textureLod(uMaskA, uv, lod);
  vec4 b = textureLod(uMaskB, uv, lod);
  return clamp(dot(a.rgb, uWordA) + dot(b.rg, uWordB), 0.0, 1.0);
}
float ghost(vec2 px) {
  vec2 uv = toUv(px);
  return clamp(dot(textureLod(uMaskA, uv, 1.0).rgb, uGhostA) + dot(textureLod(uMaskB, uv, 1.0).rg, uGhostB), 0.0, 1.0);
}
/** Light on a surface h below the lamp and d across from it. */
float falloff(float d, float h) {
  return pow(h * h / (d * d + h * h), 1.5);
}

void main() {
  vec2 px = vec2(vScreen.x, 1.0 - vScreen.y) * uView;
  float m = word(px, 0.0);
  float jitter = hash12(px + fract(uTime) * 91.0) * 6.2831;

  // The letters float uLift above the set, so a lamp uHeight up throws their exact silhouette:
  // a point on the set is in shadow if the letters cover the spot on the line toward the lamp.
  float t = (uHeight - uLift) / uHeight;
  float radius = mix(16.0, 150.0, uSoft);
  float soft = 0.0;
  for (int i = 0; i < 8; i++) {
    float f = float(i);
    float r = sqrt((f + 0.5) / 8.0) * radius;
    float a = f * 2.39996 + jitter;
    vec2 lamp = uLight + vec2(cos(a), sin(a)) * r;
    soft += word(lamp + (px - lamp) * t, 1.0);
  }
  soft /= 8.0;
  float hard = word(uLight + (px - uLight) * t, 0.0);

  // The set: a dark sweep, lit by the lamp and blasted by the strobe.
  float d = length(px - uLight);
  float onSet = falloff(d, uHeight);
  vec3 sweep = mix(vec3(0.045, 0.05, 0.06), vec3(0.1, 0.105, 0.12), smoothstep(0.0, 1.0, px.y / uView.y));
  vec3 set = sweep * (0.3 + 5.0 * uModel * onSet * (1.0 - soft * 0.92));
  set += vec3(1.0, 0.99, 0.97) * uStrobe * onSet * (1.0 - hard) * 1.5;
  // Contact shadow round the letters.
  set *= 1.0 - word(px, 4.0) * 0.55 * (1.0 - m);
  // A pool of light on the form at the end.
  set += vec3(0.85, 0.88, 0.95) * uPoolPower * falloff(length(px - uPool), uView.y * 0.3) * 0.22;

  // The letters, closer to the lamp, with a rim on the edges that face it.
  float onLetters = falloff(d, uHeight - uLift);
  vec2 g = vec2(word(px + vec2(2.0, 0.0), 0.0) - word(px - vec2(2.0, 0.0), 0.0), word(px + vec2(0.0, 2.0), 0.0) - word(px - vec2(0.0, 2.0), 0.0));
  float rim = max(0.0, dot(normalize(-g + 0.00001), normalize(uLight - px))) * min(length(g) * 2.0, 1.0);
  vec3 letters = vec3(0.88, 0.89, 0.92) * (0.05 + 1.3 * uModel * onLetters + 2.2 * uStrobe * onLetters);
  letters += rim * 0.45 * (uModel + uStrobe);
  vec3 color = mix(set, letters, m);

  // The last word, burnt in as a cobalt afterimage.
  vec2 centre = uView * 0.5;
  color = mix(color, uCobalt * 1.3, ghost(centre + (px - centre) * 0.985) * uGhost * (1.0 - m));

  color += uStrobe * 0.25;
  color = 1.0 - exp(-color * 1.7);
  color += (hash12(px * 1.3 + fract(uTime * 9.1) * 211.0) - 0.5) * 0.035;

  // The opening: the paper cuts to a dark set.
  gl_FragColor = vec4(mix(uPaper, color, uSet), 1.0);
}`

export default function createStrobe(context: Context): ContactVersion {
  const { gl, stage, coarse, line, card, pointer } = context
  const { renderer } = gl

  const maskA = createTextMask(gl, stage)
  const maskB = createTextMask(gl, stage)
  const uniforms = {
    uMaskA: { value: maskA.texture as THREE.Texture },
    uMaskB: { value: maskB.texture as THREE.Texture },
    uWordA: { value: new THREE.Vector3() },
    uWordB: { value: new THREE.Vector2() },
    uGhostA: { value: new THREE.Vector3() },
    uGhostB: { value: new THREE.Vector2() },
    uGhost: { value: 0 },
    uView: { value: new THREE.Vector2() },
    uLight: { value: new THREE.Vector2() },
    uHeight: { value: 300 },
    uLift: { value: 40 },
    uModel: { value: 0 },
    uStrobe: { value: 0 },
    uSoft: { value: 0 },
    uPool: { value: new THREE.Vector2() },
    uPoolPower: { value: 0 },
    uSet: { value: 0 },
    uTime: { value: 0 },
    uPaper: { value: rawColor(PAPER) },
    uCobalt: { value: rawColor(COBALT) },
  }
  const material = new THREE.ShaderMaterial({ uniforms, vertexShader: SCREEN_VERTEX, fragmentShader })
  const scene = new THREE.Scene()
  scene.add(screenQuad(material))
  const camera = new THREE.Camera()

  // Readouts.
  const marks = hudElement(
    context,
    'strobe__hud',
    `<p class="chud chud--tl">Strobe ▸ 1/250 sync</p>
     <p class="chud chud--tr strobe__lamp"><i class="chud__dot is-off"></i><span>Warming up</span></p>
     <p class="chud chud--bl">${hint('Move the light. Click to fire.', 'Drag to move the light. Tap to fire.', coarse)}</p>
     <p class="chud chud--br strobe__frame">Frame 00 / ${pad(WORDS.length)}</p>`,
  )
  marks.style.color = '#fff'
  marks.style.opacity = '0'
  const lampDot = marks.querySelector<HTMLElement>('.strobe__lamp .chud__dot')!
  const lampText = marks.querySelector<HTMLElement>('.strobe__lamp span')!
  const frameLabel = marks.querySelector<HTMLElement>('.strobe__frame')!
  let shownLamp = ''
  let shownFrame = ''

  let lineBox: Box = { left: 0, top: 0, width: 0, height: 0 }
  let short = 1
  function resize() {
    uniforms.uView.value.set(gl.width, gl.height)
    short = Math.min(gl.width, gl.height)
    const gutter = parseFloat(getComputedStyle(context.root).getPropertyValue('--gutter')) || 24
    const maxWidth = gl.width - gutter * 2
    const channels = ['#f00', '#0f0', '#00f']
    maskA.begin()
    WORDS.slice(0, 3).forEach((text, i) => maskA.drawWord(text, line, gl.width / 2, gl.height * 0.48, maxWidth, channels[i]))
    maskA.commit()
    maskB.begin()
    maskB.drawWord(WORDS[3], line, gl.width / 2, gl.height * 0.48, maxWidth, '#f00')
    lineBox = maskB.drawElement(line, '#0f0')
    maskB.commit()
    const form = boxIn(card, stage)
    uniforms.uPool.value.set(form.left + form.width / 2, form.top + form.height / 2)
  }
  resize()

  /** One word on, by its index; -1 for none and 4 for "Your turn.". */
  function setWord(a: THREE.Vector3, b: THREE.Vector2, index: number) {
    a.set(index === 0 ? 1 : 0, index === 1 ? 1 : 0, index === 2 ? 1 : 0)
    b.set(index === 3 ? 1 : 0, index === 4 ? 1 : 0)
  }

  // The lamp: its key position, eased; the pointer takes over while it is on the stage.
  const key = { x: 0.5, y: 0.3, height: 0.5, lift: 0.09 }
  const light = { x: 0, y: 0 }
  let lightReady = false

  // The strobe. At most one flash every half second, whatever the scroll or clicking does.
  const allow = flashGate(500)
  let recycled = 0
  function fire(strength = 1) {
    if (!allow()) return false
    gsap.killTweensOf(uniforms.uStrobe)
    gsap.fromTo(uniforms.uStrobe, { value: strength }, { value: 0, duration: 0.5, ease: 'expo.out' })
    recycled = 0.5
    return true
  }

  let beat = -1
  let shownWord = -1
  function setBeat(next: number, immediate: boolean) {
    if (next === beat) return
    const forward = next > beat
    beat = next
    const previous = shownWord
    shownWord = next
    setWord(uniforms.uWordA.value, uniforms.uWordB.value, next)
    const k = KEYS[Math.max(0, next)]
    gsap.killTweensOf(key)
    if (immediate) {
      Object.assign(key, { x: k.x, y: k.y, height: k.height })
      return
    }
    // A hard cut: the strobe fires (when it has recycled), the old word burns on in cobalt.
    gsap.to(key, { x: k.x, y: k.y, height: k.height, duration: 0.35, ease: 'power3.out' })
    if (previous >= 0) {
      setWord(uniforms.uGhostA.value, uniforms.uGhostB.value, previous)
      gsap.killTweensOf(uniforms.uGhost)
      gsap.fromTo(uniforms.uGhost, { value: 0.75 }, { value: 0, duration: 0.9, ease: 'power2.out' })
    }
    if (next >= 0) {
      fire(forward ? 1 : 0.6)
      kick(stage, coarse ? 7 : 12, 0.35)
    }
  }

  let landed = false
  let ending: gsap.core.Timeline | undefined

  function frame({ phase, velocity, dt, time }: FrameState) {
    uniforms.uTime.value = time
    if (!landed) {
      const next = beatOf(phase, WORDS.length)
      setBeat(next, Math.abs(next - beat) > 1)
    }

    // The opening: lights out, then the modelling lamp flickers on.
    uniforms.uSet.value = smoothstep(0, 0.3, phase.open)
    const warm = smoothstep(0.4, 0.95, phase.open)
    const flicker = warm < 1 && warm > 0 ? (Math.sin(time * 53) * Math.sin(time * 17.3) > 0.2 ? 0.35 : 1) : 1
    const base = landed ? 0.6 : 0.85
    uniforms.uModel.value = warm * flicker * base

    // Where the lamp is: the word's key, or the pointer. Swings with the scroll.
    let tx = key.x * gl.width
    let ty = key.y * gl.height
    if (beat < 0 && !landed) {
      tx = gl.width * (0.5 + 0.32 * Math.sin(time * 0.7))
      ty = gl.height * (0.4 + 0.2 * Math.cos(time * 0.9))
    }
    if (landed) {
      tx = lineBox.left + lineBox.width * 0.5
      ty = lineBox.top + lineBox.height * 0.2
    }
    if (pointer.active) {
      const pull = landed ? 0.35 : 1
      tx = lerp(tx, pointer.x, pull)
      ty = lerp(ty, pointer.y, pull)
    }
    ty += clamp(velocity, -4, 4) * short * 0.04
    if (!lightReady) {
      light.x = tx
      light.y = ty
      lightReady = true
    }
    const k = approach(dt, pointer.active ? 45 : 160)
    light.x += (tx - light.x) * k
    light.y += (ty - light.y) * k
    uniforms.uLight.value.set(light.x, light.y)
    uniforms.uHeight.value = Math.max(key.height * short, 40)
    uniforms.uLift.value = key.lift * short

    // Readouts.
    recycled = Math.max(0, recycled - dt / 1000)
    const lampState = warm < 1 ? 'warm' : recycled > 0 ? 'recycle' : 'ready'
    if (lampState !== shownLamp) {
      shownLamp = lampState
      lampDot.classList.toggle('is-off', lampState !== 'ready')
      lampText.textContent = lampState === 'warm' ? 'Warming up' : lampState === 'recycle' ? 'Recycling' : 'Ready'
    }
    const frameText = `Frame ${pad(Math.max(0, beat + 1))} / ${pad(WORDS.length)}`
    if (frameText !== shownFrame) frameLabel.textContent = shownFrame = frameText
    marks.style.opacity = String(smoothstep(0.3, 0.8, phase.open) * (landed ? 0 : 1))

    renderer.render(scene, camera)
  }

  function land(on: boolean, immediate: boolean): Landing {
    landed = on
    ending?.kill()
    if (on) {
      context.stamp('Strobe ▸ 1/250 s')
      beat = WORDS.length - 1
    }
    const word = on ? 4 : Math.max(0, beat)
    const target = on ? 1 : 0
    const lift = on ? 0.05 : 0.09
    const height = on ? 1.1 : KEYS[WORDS.length - 1].height
    gsap.killTweensOf(key)
    if (immediate) {
      shownWord = word
      setWord(uniforms.uWordA.value, uniforms.uWordB.value, word)
      uniforms.uSoft.value = target
      uniforms.uPoolPower.value = target
      Object.assign(key, { lift, height })
      return { delay: 0, enter: 'rise' }
    }
    // The final flash lands the line; the light turns into a broad softbox over it.
    ending = gsap.timeline()
    const previous = shownWord
    shownWord = word
    setWord(uniforms.uWordA.value, uniforms.uWordB.value, word)
    if (previous >= 0 && previous !== word) {
      setWord(uniforms.uGhostA.value, uniforms.uGhostB.value, previous)
      ending.fromTo(uniforms.uGhost, { value: 0.8 }, { value: 0, duration: 1.0, ease: 'power2.out' }, 0)
    }
    if (on) {
      fire(1)
      ending.add(kick(stage, coarse ? 10 : 16, 0.45), 0)
    }
    ending.to(uniforms.uSoft, { value: target, duration: on ? 0.9 : 0.3, ease: 'power2.out' }, 0.05)
    ending.to(uniforms.uPoolPower, { value: target, duration: on ? 1.0 : 0.3, ease: 'power2.out' }, on ? 0.35 : 0)
    ending.to(key, { lift, height, duration: 0.8, ease: 'power2.out' }, 0)
    return { delay: on ? 0.35 : 0, enter: 'rise' }
  }

  return {
    mood: 'dark',
    drawsLine: true,
    frame,
    land,
    tap() {
      if (fire(landed ? 0.6 : 1)) kick(stage, coarse ? 5 : 8, 0.3)
    },
    send() {
      if (fire(0.8)) kick(stage, 6, 0.3)
    },
    resize,
    destroy() {
      ending?.kill()
      gsap.killTweensOf([key, uniforms.uStrobe, uniforms.uGhost, uniforms.uSoft, uniforms.uPoolPower])
      marks.remove()
      scene.traverse((object) => {
        if (object instanceof THREE.Mesh) object.geometry.dispose()
      })
      material.dispose()
      maskA.dispose()
      maskB.dispose()
      context.stamp('')
    },
  }
}
