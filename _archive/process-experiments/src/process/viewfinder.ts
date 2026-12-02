import gsap from 'gsap'
import * as THREE from 'three'
import { createCorners } from '../work/corners.ts'
import { rawColor } from '../work/gl.ts'
import { approach, clamp, lerp, smoothstep } from '../work/math.ts'
import {
  COBALT,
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
  rectIn,
  screenQuad,
  stepSwitch,
  textStep,
} from './common.ts'
import type { Context, FrameState, Version } from './version.ts'

/**
 * Crash zoom. The screen is a viewfinder. Each step is a focal length, and
 * between steps the lens whips to the next one: the photo streaks out from the
 * burst point and the next one bursts out of the same streak. Autofocus points
 * hunt, then lock.
 */

const LENSES = [
  { mm: 24, settings: 'f/4 ▸ 1/125 ▸ ISO 200' },
  { mm: 50, settings: 'f/2 ▸ 1/250 ▸ ISO 400' },
  { mm: 85, settings: 'f/1.8 ▸ 1/200 ▸ ISO 800' },
  { mm: 200, settings: 'f/2.8 ▸ 1/500 ▸ ISO 100' },
]
const backOut = gsap.parseEase('back.out(1.2)')
/** Autofocus points, as fractions of the viewfinder. */
const AF = Array.from({ length: 15 }, (_, i) => ({ x: 0.2 + (i % 5) * 0.15, y: 0.3 + Math.floor(i / 5) * 0.2 }))

const fragmentShader = (taps: number) => /* glsl */ `
#define TAPS ${taps}
uniform sampler2D uMap;
uniform vec4 uWin;
uniform vec2 uView;
uniform vec4 uWindow;
uniform float uOpen;
uniform float uZoom;
uniform vec2 uBurst;
uniform float uBlur;
uniform float uStar;
uniform vec2 uStarAt;
uniform float uFlash;
uniform vec3 uCobalt;
uniform vec3 uPaper;
varying vec2 vScreen;
${PROCESS_GLSL}

vec2 zoomAt(vec2 local, float scale) {
  return uBurst + (local - uBurst) / (uZoom * scale);
}

void main() {
  vec2 px = vec2(vScreen.x, 1.0 - vScreen.y) * uView;

  // Cobalt rushes out from the centre in uneven rays, a zoom burst of colour.
  vec2 d = px - uStarAt;
  float ray = hash12(vec2(floor((atan(d.y, d.x) + 3.1416) * 38.0), 3.0));
  float reach = uStar * (0.55 + 0.45 * ray);
  vec3 color = mix(uPaper, uCobalt, 1.0 - smoothstep(reach - 1.5, reach + 1.5, length(d)));

  // The viewfinder window, opening from its centre.
  vec2 centre = uWindow.xy + uWindow.zw * 0.5;
  vec2 size = max(uWindow.zw * uOpen, vec2(1.0));
  float edge = box(px - centre, size * 0.5, 14.0 * uOpen);
  float inside = (1.0 - smoothstep(-1.0, 1.0, edge)) * step(0.001, uOpen);
  vec2 local = (px - centre) / size + 0.5;

  // Gradients are taken here, before any branch, so mip levels stay defined.
  vec2 uv0 = photoUv(uWin, zoomAt(local, 1.0));
  float spread = exp2(uBlur * 6.0);
  vec2 gx = dFdx(uv0) * spread;
  vec2 gy = dFdy(uv0) * spread;
  if (inside > 0.001) {
    vec3 photo;
    if (uBlur < 0.002) {
      photo = textureGrad(uMap, uv0, gx, gy).rgb;
    } else {
      // Radial blur toward the burst point. Each tap is tinted along the spectrum,
      // so the streaks fringe red to blue for the price of one read a tap.
      vec3 sum = vec3(0.0);
      vec3 weight = vec3(0.0);
      float jitter = hash12(px) / float(TAPS);
      for (int i = 0; i < TAPS; i++) {
        float f = float(i) / float(TAPS) + jitter;
        vec3 tint = clamp(vec3(1.5 - 2.0 * f, 1.0 - abs(2.0 * f - 1.0), 2.0 * f - 0.5), 0.0, 1.0) + 0.15;
        sum += textureGrad(uMap, photoUv(uWin, zoomAt(local, 1.0 / (1.0 - uBlur * f))), gx, gy).rgb * tint;
        weight += tint;
      }
      photo = sum / weight;
    }
    // Darker at the foot for the step text, at the top for the readouts, and toward the corners.
    photo *= 1.0 - smoothstep(0.42, 1.0, local.y) * 0.62 - (1.0 - smoothstep(0.0, 0.2, local.y)) * 0.3;
    photo *= 1.0 - 0.3 * pow(length(local - 0.5) * 1.3, 2.5);
    color = mix(color, photo, inside);
  }
  // A hairline round the window.
  color = mix(color, vec3(1.0), (1.0 - smoothstep(0.5, 1.5, abs(edge))) * 0.35 * step(0.001, uOpen));
  color = mix(color, vec3(1.0), uFlash);
  gl_FragColor = vec4(color, 1.0);
}`

export default function createZoom(context: Context): Version {
  const { gl, steps, stage, pointer, coarse } = context
  const { photos, dispose: disposePhotos } = loadPhotos(gl, steps, coarse)

  const uniforms = {
    uMap: { value: photos[0].texture as THREE.Texture },
    uWin: { value: new THREE.Vector4(0, 0, 1, 1) },
    uView: { value: new THREE.Vector2() },
    uWindow: { value: new THREE.Vector4() },
    uOpen: { value: 0 },
    uZoom: { value: 1 },
    uBurst: { value: new THREE.Vector2(0.5, 0.5) },
    uBlur: { value: 0 },
    uStar: { value: 0 },
    uStarAt: { value: new THREE.Vector2() },
    uFlash: { value: 0 },
    uCobalt: { value: rawColor(COBALT) },
    uPaper: { value: rawColor(PAPER) },
  }
  const material = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: SCREEN_VERTEX,
    fragmentShader: fragmentShader(coarse ? 12 : 20),
  })
  const scene = new THREE.Scene()
  scene.add(screenQuad(material))
  const camera = new THREE.Camera()

  // The viewfinder: its box sets the window; the readouts and AF points sit in it.
  const finder = hudElement(
    context,
    'finder',
    `<div class="finder__marks">
       <p class="finder__mm readout"></p>
       <p class="finder__settings"></p>
       <p class="finder__frame"></p>
       <div class="finder__af">${AF.map(
         ({ x, y }) =>
           `<span class="finder__point focus-corners" style="left:${x * 100}%;top:${y * 100}%"><i></i><i></i><i></i><i></i></span>`,
       ).join('')}</div>
     </div>`,
  )
  // The marks shake; the finder itself stays put, since its box is the window.
  const marks = finder.querySelector<HTMLElement>('.finder__marks')!
  const mmLabel = finder.querySelector<HTMLElement>('.finder__mm')!
  const settingsLabel = finder.querySelector<HTMLElement>('.finder__settings')!
  const frameLabel = finder.querySelector<HTMLElement>('.finder__frame')!
  const points = [...finder.querySelectorAll<HTMLElement>('.finder__point')]
  const lock = createCorners('finder__lock', context.hud)

  const text = stepSwitch(
    steps,
    (index, direction) => {
      const { element } = steps[index]
      gsap.killTweensOf(element)
      // The text slams in with the zoom, from far too close.
      gsap.fromTo(
        element,
        { opacity: 0, scale: direction > 0 ? 1.6 : 0.5, filter: 'blur(14px)', transformOrigin: '0% 100%' },
        { opacity: 1, scale: 1, filter: 'blur(0px)', duration: 0.6, ease: 'expo.out' },
      )
    },
    (index, direction) => {
      const { element } = steps[index]
      gsap.killTweensOf(element)
      gsap.to(element, {
        opacity: 0,
        scale: direction > 0 ? 0.55 : 1.6,
        filter: 'blur(10px)',
        transformOrigin: '0% 100%',
        duration: 0.26,
        ease: 'power2.in',
      })
    },
  )

  let windowBox = rectIn(finder, stage)
  function resize() {
    windowBox = rectIn(finder, stage)
    uniforms.uView.value.set(gl.width, gl.height)
    uniforms.uWindow.value.set(windowBox.left, windowBox.top, windowBox.width, windowBox.height)
    uniforms.uStarAt.value.set(windowBox.left + windowBox.width / 2, windowBox.top + windowBox.height / 2)
  }
  resize()

  const allow = flashGate()
  const flash = { value: 0 }
  let step = -1
  let shownMm = ''
  let hunt = 0
  const burst = { x: 0.5, y: 0.5 }
  const target = { x: 0.5, y: 0.5 }

  function frame({ phase, velocity, dt }: FrameState) {
    const { flood, drain, change } = phase
    const { width, height } = windowBox
    const cx = windowBox.left + width / 2
    const cy = windowBox.top + height / 2
    const reach = Math.max(Math.hypot(cx, cy), Math.hypot(gl.width - cx, gl.height - cy)) / 0.55 + 20

    // Cobalt bursts in, then the viewfinder opens on a photo already rushing out of a zoom.
    const starIn = easeIn(clamp(flood / 0.6))
    const starOut = inOut(clamp((drain - 0.45) / 0.55))
    uniforms.uStar.value = reach * starIn * (1 - starOut)
    context.setInk(smoothstep(0.35, 0.6, starIn) * (1 - smoothstep(0.35, 0.7, starOut)))
    const opening = clamp((flood - 0.45) / 0.55)
    const closing = easeIn(clamp(drain / 0.5))
    uniforms.uOpen.value = backOut(opening) * (1 - closing)

    if (phase.step !== step) {
      const crossed = step >= 0 && change.from >= 0
      step = phase.step
      settingsLabel.textContent = LENSES[step].settings
      frameLabel.textContent = `▸ ${String(step + 1).padStart(4, '0')}`
      if (crossed && allow()) gsap.fromTo(flash, { value: 0.7 }, { value: 0, duration: 0.4, ease: 'power2.out' })
    }
    uniforms.uMap.value = photos[step].texture

    // A slow push-in through the step, and the crash zoom across each change.
    const within = phase.at - step
    let zoom = 1 + 0.12 * clamp(within)
    let blur = 0
    let mm = LENSES[step].mm * zoom
    if (change.from >= 0) {
      const from = LENSES[change.from].mm
      const to = LENSES[change.from + 1].mm
      if (change.t < 0.5) {
        const k = easeIn(change.t * 2)
        zoom *= 1 + 3.4 * k
        blur = 0.62 * k
      } else {
        const k = 1 - easeOut((change.t - 0.5) * 2)
        zoom *= 1 + 2.8 * k
        blur = 0.62 * k
      }
      // The readout races through the focal lengths between.
      mm = lerp(from, to, change.t) * (1 + Math.sin(change.t * Math.PI) * 0.5)
    }
    if (flood < 1) {
      const k = 1 - easeOut(clamp((flood - 0.45) / 0.55))
      zoom *= 1 + 2.6 * k
      blur = Math.max(blur, 0.62 * k)
    }
    blur = Math.max(blur, 0.55 * closing)
    blur = Math.min(0.75, blur + Math.min(Math.abs(velocity) * 0.035, 0.18))
    // Nothing to blur while the window is shut.
    if (uniforms.uOpen.value < 0.001) blur = 0
    uniforms.uZoom.value = zoom
    uniforms.uBlur.value = blur
    const mmText = `${Math.round(mm)} mm`
    if (mmText !== shownMm) {
      shownMm = mmText
      mmLabel.textContent = mmText
    }

    // The burst point: the pointer over the viewfinder, otherwise the photo's subject.
    const photo = photos[step]
    const win = coverWindow(uniforms.uWin.value, windowBox, photo)
    const overWindow =
      pointer.active &&
      pointer.x > windowBox.left &&
      pointer.x < windowBox.left + width &&
      pointer.y > windowBox.top &&
      pointer.y < windowBox.top + height
    if (overWindow) {
      target.x = (pointer.x - windowBox.left) / width
      target.y = (pointer.y - windowBox.top) / height
    } else {
      target.x = clamp((photo.focus.x - win.x) / win.z, 0.15, 0.85)
      target.y = clamp((photo.focus.y - win.y) / win.w, 0.15, 0.85)
    }
    const k = approach(dt, overWindow ? 60 : 220)
    burst.x += (target.x - burst.x) * k
    burst.y += (target.y - burst.y) * k
    uniforms.uBurst.value.set(burst.x, burst.y)

    // AF points hunt while the lens moves, then one locks on the burst point.
    const moving = blur > 0.08
    hunt += dt
    if (moving && hunt > 70) {
      hunt = 0
      points.forEach((point) => point.classList.toggle('is-hit', Math.random() < 0.22))
    } else if (!moving) {
      points.forEach((point) => point.classList.remove('is-hit'))
    }
    const hudOn = smoothstep(0.85, 1, flood) * (1 - smoothstep(0, 0.25, drain))
    finder.style.opacity = String(hudOn)
    const size = coarse ? 56 : 84
    const shake = Math.min(Math.abs(velocity), 5) * (coarse ? 1.2 : 2.4)
    marks.style.transform =
      shake > 0.2 ? `translate(${((Math.random() - 0.5) * shake).toFixed(1)}px, ${((Math.random() - 0.5) * shake).toFixed(1)}px)` : ''
    lock.update(
      !moving && hudOn > 0.5
        ? {
            left: windowBox.left + burst.x * width - size / 2,
            top: windowBox.top + burst.y * height - size / 2,
            width: size,
            height: size,
          }
        : null,
      dt,
      50,
    )

    uniforms.uFlash.value = flash.value
    text.show(textStep(flood, drain, step))
    gl.renderer.render(scene, camera)
  }

  return {
    frame,
    resize,
    destroy() {
      gsap.killTweensOf(flash)
      text.destroy()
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
