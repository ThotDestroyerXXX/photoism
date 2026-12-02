import gsap from 'gsap'
import { SplitText } from 'gsap/SplitText'
import * as THREE from 'three'
import { GLSL, rawColor } from '../work/gl.ts'
import { clamp, lerp, smoothstep } from '../work/math.ts'
import {
  PAPER,
  PROCESS_GLSL,
  SCREEN_VERTEX,
  easeOut,
  hint,
  hudElement,
  inOut,
  keeperSources,
  kick,
  loadPictures,
  pad,
  screenQuad,
  type Picture,
} from './common.ts'
import { beatOf } from './phase.ts'
import type { ContactVersion, Context, FrameState, Landing } from './version.ts'

/**
 * Stop down. Nine black blades sweep in from the screen edges to f/1.4 over a
 * photo from the Work wall, soft at that aperture. Each beat clicks down a
 * stop: the iris snaps shut for an instant, the next photo cuts in, and it
 * reopens smaller and sharper. Dragging sideways turns the ring. At the end
 * the pinhole closes, the blades burst open past the frame and the form sits
 * on paper.
 */

/** Full stops from f/1.4 to f/22. A stop's index is its distance from f/1.4. */
const STOPS = ['1.4', '2', '2.8', '4', '5.6', '8', '11', '16', '22']
const SPEEDS = ['2000', '1000', '500', '250', '125', '60', '30', '15', '8']
/** Where each beat sets the ring. */
const BEAT_STOPS = [2, 4, 6, 8]
/** Which keepers show through the iris: one at f/1.4 and one for each beat. */
const PHOTOS = [5, 0, 6, 3, 8]
const fNumber = (stop: number) => 1.4 * Math.pow(Math.SQRT2, stop)

const fragmentShader = /* glsl */ `
uniform sampler2D uMap;
uniform vec4 uWin;
uniform vec2 uView;
uniform float uR;
uniform float uRot;
uniform float uSpin;
uniform float uDefocus;
uniform float uFringe;
uniform float uInside;
uniform vec3 uPaper;
uniform float uTime;
varying vec2 vScreen;
${GLSL}
${PROCESS_GLSL}

const float SEG = 6.2831853 / 9.0;

/** Signed distance to the opening: nine sides that bow outward a little. */
float opening(vec2 p, float r, float rot) {
  float a = atan(p.y, p.x) - rot;
  float k = floor(a / SEG + 0.5);
  float ca = k * SEG + rot;
  vec2 n = vec2(cos(ca), sin(ca));
  float along = dot(p, vec2(-n.y, n.x));
  return dot(p, n) - r - 0.2 * along * along / max(r, 1.0);
}

/** The blades: black metal in a pinwheel, each catching a little light along its top edge. */
vec3 metal(vec2 p, float d, float r, float rot) {
  float spiral = atan(p.y, p.x) - rot + 0.9 * log(max(length(p), r + 1.0) / max(r, 1.0));
  float f = fract(spiral / SEG);
  float id = floor(spiral / SEG);
  float sheen = pow(0.5 + 0.5 * cos(id * SEG + rot * 1.3 - 0.8), 6.0);
  float shade = 0.03 + 0.045 * f + sheen * (0.05 + 0.09 * f);
  float lip = (1.0 - smoothstep(0.0, 0.03, f)) * (0.08 + 0.18 * sheen);
  float rim = (1.0 - smoothstep(0.0, 2.5, d)) * 0.22;
  return vec3(shade + lip + rim) * vec3(0.93, 0.96, 1.0);
}

void main() {
  vec2 px = vec2(vScreen.x, 1.0 - vScreen.y) * uView;
  vec2 p = px - uView * 0.5;
  vec2 local = px / uView;

  // Through the opening: the photo, as soft as the aperture makes it, or the paper at the end.
  vec2 uv = photoUv(uWin, local);
  float bias = log2(1.0 + uDefocus * 0.25);
  vec2 disc = uDefocus * uWin.zw / uView;
  vec3 photo = soften(uMap, uv, disc, vec2(0.0), bias);
  photo = fringe(uMap, photo, uv, vec2(uFringe / uView.x, 0.0), bias);
  float corner = pow(length(local - 0.5) * 1.3, 2.4) * 0.35;
  photo *= 1.0 - corner;
  vec3 inside = mix(photo, uPaper, uInside);

  // The blades, smeared round when they spin fast.
  vec3 color = vec3(0.0);
  int taps = uSpin > 0.002 ? 7 : 1;
  for (int i = 0; i < 7; i++) {
    if (i >= taps) break;
    float rot = uRot + (taps > 1 ? uSpin * (float(i) / 6.0 - 0.5) : 0.0);
    float d = opening(p, uR, rot);
    float open = 1.0 - smoothstep(-1.0, 1.0, d);
    color += mix(metal(p, d, uR, rot), inside, open);
  }
  color /= float(taps);
  color += (hash12(px + fract(uTime * 5.7) * 331.0) - 0.5) * 0.025;
  gl_FragColor = vec4(color, 1.0);
}`

export default function createIris(context: Context): ContactVersion {
  const { gl, stage, coarse, line } = context
  const { renderer } = gl
  const { large } = keeperSources()
  const { pictures, dispose: disposePictures } = loadPictures(
    gl,
    PHOTOS.map((i) => large[i]),
    coarse ? 1280 : 2048,
    '#1a1d24',
  )

  const uniforms = {
    uMap: { value: pictures[0].texture },
    uWin: { value: new THREE.Vector4(0, 0, 1, 1) },
    uView: { value: new THREE.Vector2() },
    uR: { value: 1 },
    uRot: { value: 0 },
    uSpin: { value: 0 },
    uDefocus: { value: 0 },
    uFringe: { value: 0 },
    uInside: { value: 1 },
    uPaper: { value: rawColor(PAPER) },
    uTime: { value: 0 },
  }
  const material = new THREE.ShaderMaterial({ uniforms, vertexShader: SCREEN_VERTEX, fragmentShader })
  const scene = new THREE.Scene()
  scene.add(screenQuad(material))
  const camera = new THREE.Camera()

  // Readouts and the ring's scale.
  const marks = hudElement(
    context,
    'iris__hud',
    `<p class="chud chud--tl">Aperture ▸ 9 blades</p>
     <p class="chud chud--tr chud--big iris__f">f/1.4</p>
     <p class="chud chud--tr chud--under iris__speed">1/2000 ▸ ISO 100</p>
     <p class="chud chud--bl">${hint('Drag to turn the aperture ring', 'Drag sideways to turn the ring', coarse)}</p>
     <p class="chud chud--br iris__frame">Frame 01 / ${pad(PHOTOS.length)}</p>
     <div class="iris__tape"><i class="iris__index"></i><p class="iris__stops">${STOPS.map((s) => `<span>${s}</span>`).join('')}</p></div>`,
  )
  marks.style.color = '#fff'
  marks.style.opacity = '0'
  const fLabel = marks.querySelector<HTMLElement>('.iris__f')!
  const speedLabel = marks.querySelector<HTMLElement>('.iris__speed')!
  const frameLabel = marks.querySelector<HTMLElement>('.iris__frame')!
  const tape = marks.querySelector<HTMLElement>('.iris__stops')!
  const ticks = [...tape.children] as HTMLElement[]
  let shownF = ''
  let shownFrame = ''
  let shownTick = -1

  /** Everything the beats and the ending animate. */
  const iris = {
    /** The ring's stop from the scroll, 0 (f/1.4) to 8 (f/22). */
    stop: 0,
    /** Extra stops from dragging the ring. Springs back on release. */
    turn: 0,
    /** Multiplies the opening: 0 closes it for the cut between photos. */
    blink: 1,
    /** Blade rotation added by the clicks. */
    spin: 0,
    /** Which photo is through the opening. */
    photo: 0,
    /** The ending: 0 before; the opening then follows `burst` toward fully open past the frame. */
    burst: 0,
    /** The pinhole closing just before the burst. */
    pinch: 1,
    smear: 0,
    paper: 0,
  }

  const view = { width: 0, height: 0 }
  let full = 0
  let widest = 0
  function resize() {
    view.width = gl.width
    view.height = gl.height
    uniforms.uView.value.set(gl.width, gl.height)
    // An opening big enough to clear the corners, and f/1.4's opening.
    full = Math.hypot(gl.width, gl.height) / 2 / Math.cos(Math.PI / 9) + 40
    widest = Math.min(gl.width, gl.height) * 0.46
  }
  resize()

  function cover(picture: Picture) {
    const scale = Math.max(view.width / picture.width, view.height / picture.height) * 1.04
    const sx = view.width / (picture.width * scale)
    const sy = view.height / (picture.height * scale)
    uniforms.uWin.value.set((1 - sx) / 2, (1 - sy) / 2, sx, sy)
  }

  // Beats: each is a click of the ring, played in time.
  let beat = -1
  let click: gsap.core.Timeline | undefined
  function setBeat(next: number, immediate: boolean) {
    if (next === beat) return
    beat = next
    const stop = next < 0 ? 0 : BEAT_STOPS[next]
    const photo = next + 1
    click?.kill()
    if (immediate) {
      Object.assign(iris, { stop, photo, blink: 1 })
      return
    }
    // Snap shut, cut to the next photo, and open a stop smaller with an overshoot.
    click = gsap.timeline()
    click.to(iris, { blink: 0, duration: 0.09, ease: 'power2.in' })
    click.call(() => {
      iris.photo = photo
      iris.stop = stop
    })
    click.to(iris, { blink: 1, duration: 0.5, ease: 'back.out(2.6)' })
    click.to(iris, { spin: `+=${0.4 + Math.random() * 0.2}`, duration: 0.6, ease: 'expo.out' }, 0)
    click.add(kick(stage, coarse ? 6 : 10, 0.35), 0.09)
  }

  // The ring, by hand. A detent every stop.
  let detent = 0
  let dragging = false
  function drag(dx: number, _dy: number, phase: 'start' | 'move' | 'end') {
    if (landed) return
    if (phase === 'start') {
      dragging = true
      gsap.killTweensOf(iris, 'turn')
    } else if (phase === 'move') {
      const base = iris.stop
      iris.turn = clamp(iris.turn + dx / (coarse ? 55 : 80), -base, 8 - base)
      iris.spin += dx * 0.0016
      const at = Math.round(base + iris.turn)
      if (at !== detent) {
        detent = at
        kick(stage, 3, 0.16)
      }
    } else {
      dragging = false
      gsap.to(iris, { turn: 0, duration: 0.7, ease: 'elastic.out(1, 0.45)' })
    }
  }

  let landed = false
  let split: SplitText | undefined
  let ending: gsap.core.Timeline | undefined
  gsap.set(line, { opacity: 0 })

  function frame({ phase, velocity, time }: FrameState) {
    uniforms.uTime.value = time
    if (!landed) {
      const next = beatOf(phase, BEAT_STOPS.length)
      setBeat(next, Math.abs(next - beat) > 1)
    }

    const stop = clamp(iris.stop + iris.turn, 0, 8)
    const f = fNumber(stop)
    const atStop = (widest * 1.4) / f
    // The opening: blades sweep in from past the edges and close down to f/1.4.
    const closing = inOut(clamp(phase.open / 0.85))
    let r = lerp(full, atStop, closing) * iris.blink
    // The ending: the pinhole shuts, then the blades fly open past the frame.
    r = lerp(r * iris.pinch, full * 1.6, easeOut(iris.burst))
    uniforms.uR.value = Math.max(r, 0)

    const flutter = Math.sin(time * 38) * Math.min(Math.abs(velocity), 4) * 0.012
    uniforms.uRot.value = (1 - closing) * 1.1 + iris.spin + stop * 0.09 + flutter
    uniforms.uSpin.value = iris.smear
    uniforms.uDefocus.value = (coarse ? 16 : 24) * (1.4 / f)
    uniforms.uFringe.value = Math.min(Math.abs(velocity) * 2.4, 8)
    uniforms.uInside.value = Math.max(1 - smoothstep(0.15, 0.6, phase.open), iris.paper)

    const picture = pictures[clamp(iris.photo, 0, pictures.length - 1)]
    uniforms.uMap.value = picture.texture
    cover(picture)

    // Readouts.
    const near = Math.round(stop)
    const fText = `f/${STOPS[near]}`
    if (fText !== shownF) {
      shownF = fText
      fLabel.textContent = fText
      speedLabel.textContent = `1/${SPEEDS[near]} ▸ ISO 100`
    }
    const frameText = `Frame ${pad(iris.photo + 1)} / ${pad(PHOTOS.length)}`
    if (frameText !== shownFrame) frameLabel.textContent = shownFrame = frameText
    tape.style.transform = `translateX(${(-(stop + 0.5) * 72).toFixed(1)}px)`
    if (near !== shownTick) {
      ticks[shownTick]?.classList.remove('is-on')
      ticks[near].classList.add('is-on')
      shownTick = near
    }
    marks.style.opacity = String(smoothstep(0.35, 0.85, phase.open) * (1 - iris.paper))
    if (!dragging) detent = near

    renderer.render(scene, camera)
  }

  function land(on: boolean, immediate: boolean): Landing {
    landed = on
    ending?.kill()
    split?.revert()
    split = undefined
    gsap.killTweensOf(line)
    if (on) {
      context.stamp(`f/22 ▸ 1/${SPEEDS[8]} s`)
      setBeat(BEAT_STOPS.length - 1, true)
      gsap.killTweensOf(iris, 'turn')
      iris.turn = 0
    }
    if (immediate) {
      Object.assign(iris, on ? { burst: 1, pinch: 0, smear: 0, paper: 1 } : { burst: 0, pinch: 1, smear: 0, paper: 0 })
      gsap.set(line, { opacity: on ? 1 : 0 })
      return { delay: 0, enter: 'rise' }
    }
    ending = gsap.timeline()
    if (!on) {
      ending.to(line, { opacity: 0, duration: 0.2 }, 0)
      ending.to(iris, { burst: 0, pinch: 1, paper: 0, smear: 0, duration: 0.45, ease: 'power3.inOut' }, 0)
      return { delay: 0, enter: 'rise' }
    }
    // The pinhole shuts, then the blades burst open past the frame, spinning.
    ending.to(iris, { pinch: 0, duration: 0.22, ease: 'power2.in' }, 0)
    ending.set(iris, { paper: 1 }, 0.24)
    ending.add(kick(stage, coarse ? 10 : 18, 0.5), 0.24)
    ending.fromTo(iris, { burst: 0 }, { burst: 1, duration: 1.1, ease: 'power2.out' }, 0.3)
    ending.to(iris, { spin: '+=2.6', duration: 1.2, ease: 'expo.out' }, 0.3)
    ending.fromTo(iris, { smear: 1.1 }, { smear: 0, duration: 1.0, ease: 'power2.out' }, 0.3)
    // The line slams in from the middle out.
    ending.call(
      () => {
        split = SplitText.create(line, { type: 'chars', aria: 'auto' })
        gsap.set(line, { opacity: 1 })
        gsap.from(split.chars, {
          opacity: 0,
          scale: 1.7,
          yPercent: () => (Math.random() - 0.5) * 40,
          filter: 'blur(18px)',
          duration: 0.7,
          ease: 'expo.out',
          stagger: { each: 0.035, from: 'center' },
          onComplete: () => {
            split?.revert()
            split = undefined
          },
        })
      },
      [],
      0.42,
    )
    return { delay: 0.45, enter: 'rise' }
  }

  return {
    mood: 'light',
    drawsLine: false,
    frame,
    land,
    drag,
    send() {
      // The blades snap in from the corners and back out, as if taking the picture.
      if (!landed) return
      gsap.fromTo(iris, { burst: 0.22 }, { burst: 1, duration: 0.7, ease: 'expo.out' })
      kick(stage, 5, 0.25)
    },
    resize,
    destroy() {
      click?.kill()
      ending?.kill()
      split?.revert()
      gsap.killTweensOf(iris)
      gsap.killTweensOf(line)
      gsap.set(line, { clearProps: 'opacity' })
      marks.remove()
      scene.traverse((object) => {
        if (object instanceof THREE.Mesh) object.geometry.dispose()
      })
      material.dispose()
      disposePictures()
      context.stamp('')
    },
  }
}
