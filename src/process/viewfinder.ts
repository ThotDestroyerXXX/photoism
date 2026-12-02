import gsap from 'gsap'
import * as THREE from 'three'
import { createCorners } from '../work/corners.ts'
import { GLSL, rawColor } from '../work/gl.ts'
import { approach, clamp, lerp, smoothstep } from '../work/math.ts'
import {
  COBALT,
  INK,
  PAPER,
  PROCESS_GLSL,
  SCREEN_VERTEX,
  coverWindow,
  easeIn,
  easeOut,
  flashGate,
  hudElement,
  inOut,
  loadPhotos,
  pad,
  screenQuad,
} from './common.ts'
import type { Context, FrameState, Version } from './version.ts'

/**
 * The viewfinder. The photo fills the screen inside a hairline frame. Cobalt
 * bursts in and the lens zooms out onto the first step; each step then has its
 * own camera move, and each change acts out the step that is arriving: the
 * shutter fires for Shoot, the film advances for Edit, an instant print
 * develops for Deliver. At the end the print leaves and the cobalt goes.
 *
 * The step looks below follow the markup's order: Plan, Shoot, Edit, Deliver.
 */

const LENSES = [
  { mm: 24, settings: 'f/4 ▸ 1/125 ▸ ISO 200' },
  { mm: 50, settings: 'f/2 ▸ 1/250 ▸ ISO 400' },
  { mm: 85, settings: 'f/1.8 ▸ 1/200 ▸ ISO 800' },
  { mm: 200, settings: 'f/2.8 ▸ 1/500 ▸ ISO 100' },
]

/** How each step arrives, by the index of the step arriving. A crash zoom covers jumps of more than one step. */
const SHUTTER = 1
const FILM = 2
const PRINT = 3
const CRASH = 4
const ARRIVAL = [0, SHUTTER, FILM, PRINT]
/** Seconds each change takes. */
const DURATION: Record<number, number> = { [SHUTTER]: 0.7, [FILM]: 0.85, [PRINT]: 1.05, [CRASH]: 0.75 }

const backOut = gsap.parseEase('back.out(1.2)')
const softOut = gsap.parseEase('power2.out')
/** Autofocus points, as fractions of the frame. */
const AF = Array.from({ length: 15 }, (_, i) => ({ x: 0.2 + (i % 5) * 0.15, y: 0.3 + Math.floor(i / 5) * 0.2 }))

const fragmentShader = (taps: number) => /* glsl */ `
#define TAPS ${taps}
uniform sampler2D uMapA;
uniform sampler2D uMapB;
uniform vec4 uWinA;
uniform vec4 uWinB;
uniform vec4 uLookA;
uniform vec4 uLookB;
uniform vec2 uView;
uniform float uOpen;
uniform float uZoom;
uniform vec2 uBurst;
uniform float uBlur;
uniform float uStar;
uniform vec2 uStarAt;
uniform float uKind;
uniform float uT;
uniform float uFlash;
uniform vec4 uPrint;
uniform float uPrintSide;
uniform float uGradeLine;
uniform vec3 uCobalt;
uniform vec3 uPaper;
uniform vec3 uInk;
varying vec2 vScreen;
${GLSL}
${PROCESS_GLSL}

float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash12(i), hash12(i + vec2(1.0, 0.0)), f.x),
    mix(hash12(i + vec2(0.0, 1.0)), hash12(i + vec2(1.0, 1.0)), f.x),
    f.y
  );
}

/** A flat, ungraded log look: lifted blacks, low contrast, muted, a little green. */
vec3 flatten(vec3 c) {
  vec3 f = mix(vec3(0.21), c, 0.58) + vec3(-0.01, 0.012, -0.004);
  return mix(vec3(luma(f)), f, 0.5);
}

/** Instant film part-way through developing; u is how much is still to come. Shadows come first, in patches. */
vec3 develop(vec3 c, float u, vec2 local) {
  float d = 1.0 - u;
  float n = vnoise(local * vec2(5.0, 4.0) + 2.7) * 0.6 + vnoise(local * 11.0 + 9.1) * 0.4;
  float threshold = 0.08 + n * 0.4 + luma(c) * 0.45;
  float shown = smoothstep(threshold - 0.15, threshold + 0.15, d * 1.3);
  vec3 early = mix(vec3(luma(c)), c, 0.35) * vec3(0.92, 0.98, 1.1);
  return mix(vec3(0.33, 0.39, 0.43), mix(early, c, smoothstep(0.55, 1.0, d)), shown);
}

/**
 * One photo with its step's look. look.x: defocus in pixels. look.y: where the
 * grade line is (flat to its right). look.z: how undeveloped the print still is.
 */
vec3 side(sampler2D map, vec4 win, vec4 look, vec2 local, float bias) {
  vec2 uv = photoUv(win, local);
  vec3 c;
  if (look.x > 0.5) {
    c = soften(map, uv, look.x * win.zw / uView, vec2(0.0), log2(1.0 + look.x * 0.3));
  } else {
    c = texture2D(map, uv, bias).rgb;
  }
  c = mix(c, flatten(c), smoothstep(look.y - 0.002, look.y + 0.002, local.x));
  if (look.z > 0.001) c = develop(c, look.z, local);
  return c;
}

/** Darker at the foot for the step text, at the top for the readouts, and toward the corners. */
vec3 scrim(vec3 c, vec2 local) {
  float foot = smoothstep(0.45, 1.0, local.y) * (0.35 + 0.35 * (1.0 - smoothstep(0.15, 0.75, local.x)));
  float top = (1.0 - smoothstep(0.0, 0.16, local.y)) * 0.3;
  float corner = 0.28 * pow(length(local - 0.5) * 1.3, 2.5);
  return c * (1.0 - foot - top - corner);
}

/** Photo A through the lens, with a radial zoom blur toward the burst point. */
vec3 viewA(vec2 local, vec2 px) {
  vec2 l = uBurst + (local - uBurst) / uZoom;
  if (uBlur < 0.002) return side(uMapA, uWinA, uLookA, l, 0.0);
  // Each tap is tinted along the spectrum, so the streaks fringe red to blue.
  vec3 sum = vec3(0.0);
  vec3 weight = vec3(0.0);
  float jitter = hash12(px) / float(TAPS);
  float bias = uBlur * 5.0;
  for (int i = 0; i < TAPS; i++) {
    float f = float(i) / float(TAPS) + jitter;
    vec3 tint = clamp(vec3(1.5 - 2.0 * f, 1.0 - abs(2.0 * f - 1.0), 2.0 * f - 0.5), 0.0, 1.0) + 0.15;
    sum += side(uMapA, uWinA, uLookA, uBurst + (l - uBurst) * (1.0 - uBlur * f), bias) * tint;
    weight += tint;
  }
  return sum / weight;
}

/** Plan to Shoot: the mirror swings up and blacks out the finder, the flash fires, the new frame burns in. */
vec3 shutter(vec2 local) {
  float press = 1.0 + 0.035 * smoothstep(0.0, 0.12, uT);
  vec3 a = scrim(side(uMapA, uWinA, uLookA, (local - 0.5) / press + 0.5, 0.0), local);
  float mirror = 1.0 - smoothstep(0.08, 0.3, uT) * 1.1;
  vec3 before = mix(a, uInk, smoothstep(mirror - 0.04, mirror, local.y));
  vec3 b = side(uMapB, uWinB, uLookB, local, 0.0);
  float burn = 1.0 - smoothstep(0.3, 1.0, uT);
  b = mix(b, 1.0 - exp(-b * (1.0 + burn * 7.0)), burn);
  // The old frame lingers as a negative afterimage.
  b = mix(b, vec3(1.0) - a, 0.25 * burn * burn);
  return uT < 0.3 ? before : scrim(b, local);
}

/** Shoot to Edit: the frame turns negative, the film advances one frame, and the next frame turns positive. */
vec3 film(vec2 local) {
  float negative = smoothstep(0.0, 0.2, uT) * (1.0 - smoothstep(0.8, 1.0, uT));
  float shrink = smoothstep(0.0, 0.22, uT) * (1.0 - smoothstep(0.78, 1.0, uT));
  float slide = smoothstep(0.2, 0.8, uT);
  float speed = sin(3.14159 * slide);
  slide = slide * slide * (3.0 - 2.0 * slide);
  float scale = 1.0 - 0.2 * shrink;
  vec2 p = (local - 0.5) / scale + 0.5;
  const float pitch = 1.07;
  const float rebate = 0.11;
  vec3 base = mix(vec3(0.07, 0.065, 0.07), vec3(0.4, 0.21, 0.1), negative);
  vec3 strip = vec3(0.0);
  for (int i = 0; i < 5; i++) {
    float x = p.x + slide * pitch + (float(i) / 4.0 - 0.5) * speed * 0.07;
    float index = floor(x / pitch);
    float fx = x - index * pitch;
    vec2 frameLocal = vec2(fx, p.y);
    vec3 a = side(uMapA, uWinA, uLookA, frameLocal, speed * 2.0);
    vec3 b = side(uMapB, uWinB, uLookB, frameLocal, speed * 2.0);
    vec3 c = index < 0.5 ? a : b;
    c = mix(c, (vec3(1.0) - c) * vec3(0.98, 0.64, 0.4) + vec3(0.05, 0.02, 0.0), negative);
    float inFrame = step(fx, 1.0) * step(0.0, p.y) * step(p.y, 1.0) * step(-0.5, index) * step(index, 1.5);
    strip += mix(base, c, inFrame);
  }
  strip /= 5.0;
  // Sprocket holes along both edges, moving with the film. Cobalt shows through them and past the film.
  float height = uView.y * scale;
  float holePitch = uView.x * scale * pitch / 8.0;
  float hx = mod((p.x + slide * pitch) * uView.x * scale, holePitch) - holePitch * 0.5;
  float y = p.y * height;
  float band = rebate * height;
  vec2 holeSize = vec2(holePitch * 0.2, band * 0.26);
  float hole = min(box(vec2(hx, y + band * 0.5), holeSize, 2.0), box(vec2(hx, y - height - band * 0.5), holeSize, 2.0));
  float onFilm = step(-rebate, p.y) * step(p.y, 1.0 + rebate);
  vec3 color = mix(uCobalt, strip, onFilm);
  color = mix(color, uCobalt, (1.0 - smoothstep(-0.8, 0.8, hole)) * onFilm);
  return mix(scrim(color, local), color, shrink);
}

/** An instant print: photo A or B inside a white border with a deep chin, over what is behind it. */
vec3 printed(vec2 px, vec3 behind) {
  float scale = uPrint.x;
  vec2 q = px - (uView * 0.5 + vec2(0.0, uPrint.y));
  float c = cos(uPrint.z);
  float s = sin(uPrint.z);
  q = vec2(c * q.x + s * q.y, -s * q.x + c * q.y);
  vec2 halfSize = uView * 0.5 * scale;
  float border = uView.x * scale * 0.045;
  float chin = uView.x * scale * 0.15;
  float paper = box(q - vec2(0.0, (chin - border) * 0.5), vec2(halfSize.x + border, halfSize.y + (border + chin) * 0.5), 3.0);
  float onPaper = 1.0 - smoothstep(-0.8, 0.8, paper);
  float shadow = (1.0 - smoothstep(0.0, 30.0 + 50.0 * scale, paper)) * 0.5 * (1.0 - onPaper);
  vec2 local = q / (halfSize * 2.0) + 0.5;
  float onImage = 1.0 - smoothstep(-0.8, 0.8, box(q, halfSize, 0.0));
  vec3 image;
  if (uPrintSide < 0.5) {
    image = side(uMapA, uWinA, uLookA, local, 0.0);
  } else {
    image = side(uMapB, uWinB, uLookB, local, 0.0);
  }
  // At full size the print is the screen, shaded like any other frame.
  image = mix(image, scrim(image, local), smoothstep(0.85, 1.0, scale));
  vec3 color = mix(behind * (1.0 - shadow), vec3(0.955, 0.95, 0.935), onPaper);
  return mix(color, image, onImage);
}

void main() {
  vec2 px = vec2(vScreen.x, 1.0 - vScreen.y) * uView;
  vec2 local = px / uView;

  // Cobalt rushes out from the centre in uneven rays at the start, and back in at the end.
  vec2 d = px - uStarAt;
  float ray = hash12(vec2(floor((atan(d.y, d.x) + 3.1416) * 38.0), 3.0));
  float reach = uStar * (0.55 + 0.45 * ray);
  vec3 color = mix(uPaper, uCobalt, 1.0 - smoothstep(reach - 1.5, reach + 1.5, length(d)));

  if (uKind < 0.5) {
    if (uOpen > 0.001) {
      // The frame opens from the centre, then holds the whole screen.
      vec2 size = max(uView * uOpen, vec2(1.0));
      float edge = box(px - uView * 0.5, size * 0.5, 18.0 * (1.0 - smoothstep(0.85, 1.0, uOpen)));
      vec2 inWindow = (px - uView * 0.5) / size + 0.5;
      vec3 photo = scrim(viewA(inWindow, px), inWindow);
      // Edit's grade line.
      photo = mix(photo, vec3(1.0), (1.0 - smoothstep(0.5, 1.5, abs(px.x - uGradeLine * uView.x))) * 0.85);
      color = mix(color, photo, 1.0 - smoothstep(-1.0, 1.0, edge));
    }
  } else if (uKind < 1.5) {
    color = shutter(local);
  } else if (uKind < 2.5) {
    color = film(local);
  } else {
    vec3 behind = color;
    if (uPrintSide > 0.5) behind = mix(scrim(side(uMapA, uWinA, uLookA, local, 0.0), local), uCobalt, uPrint.w);
    color = printed(px, behind);
  }
  gl_FragColor = vec4(mix(color, vec3(1.0), uFlash), 1.0);
}`

/** Where a step's camera is: zoom and centre of the crop, and its look. */
interface Look {
  zoom: number
  x: number
  y: number
  defocus: number
  split: number
  undeveloped: number
}

/** A change between two photos, played in time. A is `from`, B is `to`. */
interface Change {
  kind: number
  from: number
  to: number
  state: { t: number }
  timeline: gsap.core.Timeline
  /** True while heading for `to`; false once scrolled back toward `from`. */
  forward: boolean
  flash: number
}

export default function createViewfinder(context: Context): Version {
  const { gl, steps, pointer, coarse } = context
  const { photos, dispose: disposePhotos } = loadPhotos(gl, steps, coarse)
  const count = steps.length

  const uniforms = {
    uMapA: { value: photos[0].texture as THREE.Texture },
    uMapB: { value: photos[0].texture as THREE.Texture },
    uWinA: { value: new THREE.Vector4(0, 0, 1, 1) },
    uWinB: { value: new THREE.Vector4(0, 0, 1, 1) },
    uLookA: { value: new THREE.Vector4(0, 2, 0, 0) },
    uLookB: { value: new THREE.Vector4(0, 2, 0, 0) },
    uView: { value: new THREE.Vector2() },
    uOpen: { value: 0 },
    uZoom: { value: 1 },
    uBurst: { value: new THREE.Vector2(0.5, 0.5) },
    uBlur: { value: 0 },
    uStar: { value: 0 },
    uStarAt: { value: new THREE.Vector2() },
    uKind: { value: 0 },
    uT: { value: 0 },
    uFlash: { value: 0 },
    uPrint: { value: new THREE.Vector4(1, 0, 0, 0) },
    uPrintSide: { value: 0 },
    uGradeLine: { value: -1 },
    uCobalt: { value: rawColor(COBALT) },
    uPaper: { value: rawColor(PAPER) },
    uInk: { value: rawColor(INK) },
  }
  const material = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: SCREEN_VERTEX,
    fragmentShader: fragmentShader(coarse ? 12 : 20),
  })
  const scene = new THREE.Scene()
  scene.add(screenQuad(material))
  const camera = new THREE.Camera()

  // The hairline frame and its readouts.
  const finder = hudElement(
    context,
    'finder',
    `<div class="finder__grid"><i></i><i></i><i></i><i></i></div>
     <div class="finder__marks">
       <p class="finder__count"></p>
       <p class="finder__mm readout"></p>
       <p class="finder__settings"></p>
       <p class="finder__frame"></p>
       <div class="finder__af">${AF.map(
         ({ x, y }) =>
           `<span class="finder__point focus-corners" style="left:${x * 100}%;top:${y * 100}%"><i></i><i></i><i></i><i></i></span>`,
       ).join('')}</div>
     </div>
     <p class="finder__grade"><span>Graded ◂</span><span>▸ Log</span></p>`,
  )
  const find = (selector: string) => finder.querySelector<HTMLElement>(selector)!
  const marks = find('.finder__marks')
  const grid = find('.finder__grid')
  const gradeLabel = find('.finder__grade')
  const labels = {
    count: find('.finder__count'),
    mm: find('.finder__mm'),
    settings: find('.finder__settings'),
    frame: find('.finder__frame'),
  }
  const shownLabels = { count: '', mm: '', settings: '', frame: '' }
  function label(key: keyof typeof labels, text: string) {
    if (shownLabels[key] === text) return
    shownLabels[key] = text
    labels[key].textContent = text
  }
  const points = [...finder.querySelectorAll<HTMLElement>('.finder__point')]
  const lock = createCorners('finder__lock', context.hud)

  // Step text: one at a time. Changes carry their own text moves in their timelines.
  const texts = steps.map((step) => step.element)
  const rest = { opacity: 0, x: 0, y: 0, scale: 1, filter: 'blur(0px)' }
  function setText(index: number, visible: boolean) {
    gsap.killTweensOf(texts[index])
    gsap.set(texts[index], { ...rest, opacity: visible ? 1 : 0 })
  }
  function enterText(index: number) {
    texts.forEach((_, i) => i !== index && setText(i, false))
    gsap.killTweensOf(texts[index])
    gsap.fromTo(
      texts[index],
      { ...rest, y: 28, filter: 'blur(10px)' },
      { opacity: 1, y: 0, filter: 'blur(0px)', duration: 0.6, ease: 'expo.out' },
    )
  }
  function hideText() {
    texts.forEach((text) => {
      gsap.killTweensOf(text)
      gsap.to(text, { opacity: 0, duration: 0.25, ease: 'power2.out' })
    })
  }
  function textMoves(timeline: gsap.core.Timeline, kind: number, from: number, to: number, duration: number) {
    const out = texts[from]
    const into = texts[to]
    if (kind === SHUTTER) {
      // Cut with the mirror; the new text arrives with the flash.
      timeline.to(out, { opacity: 0, duration: 0.06 }, duration * 0.24)
      timeline.fromTo(
        into,
        { opacity: 0, scale: 1.08, filter: 'blur(8px)' },
        { opacity: 1, scale: 1, filter: 'blur(0px)', duration: 0.45, ease: 'expo.out', immediateRender: false },
        duration * 0.3,
      )
    } else if (kind === FILM) {
      // The text rides the film.
      const shift = innerWidth * 0.9
      timeline.to(out, { x: -shift, duration: duration * 0.6, ease: 'power2.inOut' }, duration * 0.2)
      timeline.fromTo(
        into,
        { x: shift, opacity: 1 },
        { x: 0, duration: duration * 0.6, ease: 'power2.inOut', immediateRender: false },
        duration * 0.2,
      )
    } else if (kind === PRINT) {
      // The new text develops with the print.
      timeline.to(out, { opacity: 0, y: 16, duration: 0.2, ease: 'power2.in' }, 0)
      timeline.fromTo(
        into,
        { opacity: 0, filter: 'blur(12px)' },
        { opacity: 1, filter: 'blur(0px)', duration: 0.55, ease: 'power2.out', immediateRender: false },
        duration * 0.5,
      )
    } else {
      // A jump: out with the zoom, in with the burst.
      timeline.to(out, { opacity: 0, scale: 0.6, filter: 'blur(10px)', duration: 0.25, ease: 'power2.in' }, 0)
      timeline.fromTo(
        into,
        { opacity: 0, scale: 1.5, filter: 'blur(12px)' },
        { opacity: 1, scale: 1, filter: 'blur(0px)', duration: 0.5, ease: 'expo.out', immediateRender: false },
        duration * 0.5,
      )
    }
  }

  // Changes: the step on screen, and the change playing, if any.
  let shown = 0
  let change: Change | null = null
  const allow = flashGate(600)
  const destination = () => (change ? (change.forward ? change.to : change.from) : shown)

  function finish(timeline: gsap.core.Timeline, end: number) {
    if (change?.timeline !== timeline) return
    change = null
    shown = end
    timeline.kill()
  }
  /** Jumps a running change to where it was heading. */
  function settle() {
    if (!change) return
    const { timeline, forward, from, to } = change
    change = null
    timeline.progress(forward ? 1 : 0, true).kill()
    shown = forward ? to : from
  }
  function goTo(target: number) {
    if (change && change.kind !== CRASH && target === (change.forward ? change.from : change.to)) {
      // Scrolled back the way it came: the same change runs the other way.
      change.forward = !change.forward
      if (change.forward) change.timeline.play()
      else change.timeline.reverse()
      return
    }
    settle()
    if (target === shown) return
    const adjacent = Math.abs(target - shown) === 1
    const kind = adjacent ? ARRIVAL[Math.max(target, shown)] : CRASH
    const from = adjacent ? Math.min(target, shown) : shown
    const to = adjacent ? from + 1 : target
    const forward = !adjacent || target > shown
    const duration = DURATION[kind]
    // Start from the first photo's text showing and the second's hidden.
    setText(from, true)
    setText(to, false)
    const state = { t: 0 }
    const timeline = gsap.timeline({
      paused: true,
      onComplete: () => finish(timeline, to),
      onReverseComplete: () => finish(timeline, from),
    })
    timeline.to(state, { t: 1, duration, ease: 'none' }, 0)
    textMoves(timeline, kind, from, to, duration)
    change = { kind, from, to, state, timeline, forward, flash: kind === SHUTTER ? (allow() ? 0.85 : 0.3) : 0 }
    if (forward) timeline.play(0)
    else timeline.progress(1, true).reverse()
  }

  const looks: [Look, Look] = [
    { zoom: 1, x: 0.5, y: 0.5, defocus: 0, split: 2, undeveloped: 0 },
    { zoom: 1, x: 0.5, y: 0.5, defocus: 0, split: 2, undeveloped: 0 },
  ]
  /** Each step's own camera move, `s` 0 to 1 through the step. */
  function stepLook(out: Look, index: number, s: number, time: number) {
    const photo = photos[index]
    // Camera moves are in shares of what the screen shows, so a tall phone crop moves as much as a wide one.
    const shape = view.width / view.height / (photo.width / photo.height)
    const spanX = Math.min(1, shape)
    const spanY = Math.min(1, 1 / shape)
    out.zoom = 1
    out.x = photo.focus.x
    out.y = photo.focus.y
    out.defocus = 0
    out.split = 2
    out.undeveloped = 0
    if (index === 0) {
      // Plan: the frame recomposes onto the subject while the thirds grid draws on.
      const k = inOut(clamp(s / 0.7))
      out.zoom = lerp(1.22, 1.04, k)
      out.x += lerp(0.12, 0, k) * spanX
      out.y += lerp(-0.08, 0, k) * spanY
    } else if (index === 1) {
      // Shoot: handheld drift, and the focus pulls in as the AF locks.
      out.defocus = (1 - smoothstep(0, 0.3, s)) * (coarse ? 6 : 11)
      out.zoom = lerp(1.06, 1.14, s)
      out.x += (Math.sin(time * 0.9) * 0.008 + Math.sin(time * 2.3) * 0.002) * spanX
      out.y += Math.cos(time * 0.7) * 0.006 * spanY
    } else if (index === 2) {
      // Edit: the grade sweeps across from the left.
      out.split = smoothstep(0.06, 0.75, s)
      out.zoom = 1.08
      out.x += lerp(-0.05, 0.05, s) * spanX
    } else {
      // Deliver: the last of the developing, pushing in toward the print.
      out.undeveloped = (1 - smoothstep(0, 0.45, s)) * 0.15
      out.zoom = lerp(1, 1.16, inOut(s))
    }
    return out
  }

  const view = { width: 0, height: 0 }
  let reach = 0
  function resize() {
    view.width = gl.width
    view.height = gl.height
    uniforms.uView.value.set(gl.width, gl.height)
    uniforms.uStarAt.value.set(gl.width / 2, gl.height / 2)
    reach = Math.hypot(gl.width, gl.height) / 2 / 0.55 + 20
  }
  resize()

  let textLive = false
  let hunt = 0
  const burst = { x: 0.5, y: 0.5 }
  const aim = { x: 0.5, y: 0.5 }

  function frame({ phase, velocity, dt, time }: FrameState) {
    const { open, close, at } = phase

    // Step changes run only once the frame is open and before the print leaves.
    // Arriving mid-section (a link, a fling) shows the step the scroll is in, with no change.
    const live = open >= 1 && close <= 0
    if (live !== textLive) {
      textLive = live
      settle()
      shown = phase.step
      if (live) enterText(shown)
      else hideText()
    }
    if (live) {
      if (phase.step !== destination()) goTo(phase.step)
    } else {
      settle()
      shown = phase.step
    }

    // Which photos are on screen, and how.
    let kind = 0
    let t = 0
    let a = shown
    let b = shown
    if (change) {
      t = change.state.t
      if (change.kind === CRASH) {
        a = t < 0.5 ? change.from : change.to
      } else {
        kind = change.kind
        a = change.from
        b = change.to
      }
    }
    const onLabel = change ? (t < 0.5 ? change.from : change.to) : shown
    const lookA = stepLook(looks[0], a, clamp(at - a), time)
    const lookB = stepLook(looks[1], b, clamp(at - b), time)

    // The opening: cobalt bursts in over a screen of scroll, then the lens eases out onto Plan.
    const starIn = easeIn(clamp(open / 0.5))
    const starOut = inOut(clamp((close - 0.55) / 0.45))
    uniforms.uStar.value = reach * starIn * (1 - starOut)
    const opening = clamp((open - 0.4) / 0.6)
    uniforms.uOpen.value = open >= 1 ? 1 : backOut(opening)
    let zoom = 1
    let blur = 0
    if (open < 1) {
      const k = 1 - softOut(opening)
      zoom = 1 + 2.4 * k
      blur = 0.55 * k
    }
    if (change?.kind === CRASH) {
      const k = t < 0.5 ? easeIn(t * 2) : 1 - easeOut((t - 0.5) * 2)
      zoom *= 1 + (t < 0.5 ? 3.2 : 2.6) * k
      blur = Math.max(blur, 0.62 * k)
    }
    // Scroll speed streaks the frame, except while Shoot pulls focus: that blur is the point there.
    if (kind === 0 && lookA.defocus <= 0.5) blur = Math.min(0.75, blur + Math.min(Math.abs(velocity) * 0.035, 0.18))
    uniforms.uZoom.value = zoom
    uniforms.uBlur.value = blur

    // The print: developing into Deliver, and leaving at the end.
    if (kind === PRINT) {
      const rise = easeOut(clamp(t / 0.28))
      const grow = inOut(clamp((t - 0.74) / 0.26))
      uniforms.uPrint.value.set(lerp(0.58, 1, grow), (1 - rise) * view.height * 1.15, lerp(-0.07, 0, grow), 0.88 * rise)
      uniforms.uPrintSide.value = 1
      lookB.undeveloped = Math.max(lookB.undeveloped, 1 - smoothstep(0.22, 0.8, t) * 0.85)
    }
    if (close > 0) {
      const form = inOut(clamp(close / 0.45))
      const drop = easeIn(clamp((close - 0.4) / 0.45))
      kind = PRINT
      uniforms.uPrint.value.set(lerp(1, 0.55, form), drop * view.height * 1.3, 0.05 * form + 0.16 * drop, 0)
      uniforms.uPrintSide.value = 0
    }
    uniforms.uKind.value = kind
    uniforms.uT.value = t
    uniforms.uFlash.value = kind === SHUTTER && t >= 0.3 ? change!.flash * Math.exp(-(t - 0.3) * 10) : 0

    // Photos, crops and looks. Defocus is dropped while the zoom blur runs; both at once cost too much.
    uniforms.uMapA.value = photos[a].texture
    uniforms.uMapB.value = photos[b].texture
    const winA = coverWindow(uniforms.uWinA.value, view, photos[a], lookA.zoom, lookA)
    coverWindow(uniforms.uWinB.value, view, photos[b], lookB.zoom, lookB)
    uniforms.uLookA.value.set(blur > 0.002 ? 0 : lookA.defocus, lookA.split, lookA.undeveloped, 0)
    uniforms.uLookB.value.set(lookB.defocus, lookB.split, lookB.undeveloped, 0)

    // Edit's grade line and its label.
    const grading = kind === 0 && !change && a === 2 && lookA.split > 0 && lookA.split < 1
    uniforms.uGradeLine.value = grading ? lookA.split : -1
    const hudOn = smoothstep(0.85, 1, open) * (1 - smoothstep(0, 0.2, close))
    gradeLabel.style.opacity = grading ? String(hudOn) : '0'
    if (grading) gradeLabel.style.transform = `translateX(${(lookA.split * view.width - finder.offsetLeft).toFixed(1)}px)`

    // Plan's thirds grid draws on and clears.
    const planS = clamp(at)
    const drawGrid = live && !change && shown === 0 ? smoothstep(0, 0.35, planS) * (1 - smoothstep(0.8, 0.98, planS)) : 0
    grid.style.setProperty('--draw', drawGrid.toFixed(3))

    // Readouts.
    const crashing = change?.kind === CRASH
    const mm = crashing
      ? lerp(LENSES[change!.from].mm, LENSES[change!.to].mm, t) * (1 + Math.sin(t * Math.PI) * 0.5)
      : LENSES[onLabel].mm * (onLabel === a ? lookA.zoom : lookB.zoom)
    label('mm', `${Math.round(mm)} mm`)
    label('settings', LENSES[onLabel].settings)
    label('count', `${pad(onLabel + 1)} / ${pad(count)}`)
    label('frame', `▸ ${pad(onLabel + 1, 4)}`)
    finder.style.opacity = String(hudOn)
    const shake = Math.min(Math.abs(velocity), 5) * (coarse ? 1.2 : 2.4)
    marks.style.transform =
      shake > 0.2 ? `translate(${((Math.random() - 0.5) * shake).toFixed(1)}px, ${((Math.random() - 0.5) * shake).toFixed(1)}px)` : ''

    // The burst point and AF lock: the pointer, otherwise the photo's subject.
    const photo = photos[a]
    if (pointer.active) {
      aim.x = pointer.x / view.width
      aim.y = pointer.y / view.height
    } else {
      aim.x = clamp((photo.focus.x - winA.x) / winA.z, 0.15, 0.85)
      aim.y = clamp((photo.focus.y - winA.y) / winA.w, 0.15, 0.85)
    }
    const k = approach(dt, pointer.active ? 60 : 220)
    burst.x += (aim.x - burst.x) * k
    burst.y += (aim.y - burst.y) * k
    uniforms.uBurst.value.set(burst.x, burst.y)

    // AF points hunt while the lens moves and while Shoot finds focus, then one locks.
    const shootHunting = !change && shown === 1 && clamp(at - 1) < 0.3
    const moving = blur > 0.08 || (change !== null && change.kind !== PRINT) || shootHunting
    hunt += dt
    if (moving && hunt > 70) {
      hunt = 0
      points.forEach((point) => point.classList.toggle('is-hit', Math.random() < 0.22))
    } else if (!moving) {
      points.forEach((point) => point.classList.remove('is-hit'))
    }
    const size = coarse ? 56 : 84
    lock.update(
      !moving && kind === 0 && hudOn > 0.5
        ? { left: burst.x * view.width - size / 2, top: burst.y * view.height - size / 2, width: size, height: size }
        : null,
      dt,
      50,
    )

    gl.renderer.render(scene, camera)
  }

  return {
    frame,
    resize,
    destroy() {
      if (change) change.timeline.kill()
      change = null
      texts.forEach((text) => {
        gsap.killTweensOf(text)
        gsap.set(text, { clearProps: 'all' })
      })
      lock.destroy()
      finder.remove()
      scene.traverse((object) => {
        if (object instanceof THREE.Mesh) object.geometry.dispose()
      })
      material.dispose()
      disposePhotos()
    },
  }
}
