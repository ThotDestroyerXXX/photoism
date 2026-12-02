import gsap from 'gsap'
import { SplitText } from 'gsap/SplitText'
import * as THREE from 'three'
import { createCorners } from '../work/corners.ts'
import { GLSL } from '../work/gl.ts'
import { approach, clamp, lerp, smoothstep, type Box } from '../work/math.ts'
import {
  PROCESS_GLSL,
  boxIn,
  flashGate,
  hint,
  hudElement,
  keeperSources,
  kick,
  loadPictures,
  pad,
  type Picture,
} from './common.ts'
import { beatOf } from './phase.ts'
import type { ContactVersion, Context, FrameState, Landing } from './version.ts'

/**
 * Self-timer. The count runs down from ten, a beat at a time, with the cobalt
 * lamp blinking faster. Photos from the Work wall fly in from every edge and
 * crowd into a group shot around one empty spot marked "You"; they shuffle
 * away from the pointer to make room. At zero the flash fires, the crowd
 * blows out of the frame and the empty spot opens into the form.
 */

const BEATS = 9
const PRINTS = 14
/** Space round each print for its shadow, in pixels. */
const MARGIN = 28

const vertexShader = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`

const fragmentShader = /* glsl */ `
uniform sampler2D uMap;
uniform vec4 uWin;
uniform vec2 uSize;
uniform float uMargin;
uniform vec2 uMotion;
uniform float uSat;
uniform float uBurn;
uniform float uAlpha;
varying vec2 vUv;
${GLSL}
${PROCESS_GLSL}

void main() {
  vec2 full = uSize + 2.0 * uMargin;
  vec2 p = (vUv - 0.5) * full;
  float d = box(p, uSize * 0.5, 3.0);
  float inPrint = 1.0 - smoothstep(-0.8, 0.8, d);
  float shadow = (1.0 - smoothstep(-4.0, uMargin, d)) * 0.2 * (1.0 - inPrint);
  float border = max(3.0, min(uSize.x, uSize.y) * 0.035);
  vec2 inner = uSize - 2.0 * border;
  float inImage = 1.0 - smoothstep(-0.8, 0.8, box(p, inner * 0.5, 1.0));
  vec2 local = clamp(p / inner + 0.5, 0.0, 1.0);
  vec2 uv = vec2(uWin.x + local.x * uWin.z, 1.0 - (uWin.y + (1.0 - local.y) * uWin.w));
  vec2 motion = uMotion / inner * uWin.zw;
  vec3 c = soften(uMap, uv, vec2(0.0), motion, log2(1.0 + length(uMotion) * 0.15));
  c = mix(vec3(luma(c)), c, uSat);
  c = mix(c, 1.0 - exp(-c * 9.0), uBurn);
  vec3 color = mix(vec3(0.985), c, inImage);
  float alpha = max(inPrint, shadow) * uAlpha;
  gl_FragColor = vec4(color * inPrint * uAlpha, alpha);
}`

interface Print {
  mesh: THREE.Mesh
  material: THREE.ShaderMaterial
  picture: Picture
  /** Where it settles in the crowd, and where it flies in from. */
  slot: { x: number; y: number; width: number; height: number; rotation: number; depth: number }
  from: { x: number; y: number; rotation: number }
  /** 0 off screen, 1 in its place. */
  arrive: number
  /** 0 in place, 1 blown out of the frame by the flash. */
  blast: number
  /** The beat it arrives on. */
  beat: number
  push: { x: number; y: number }
  last: { x: number; y: number } | null
}

/** The same shuffle every visit. */
function seeded(seed: number) {
  let s = seed
  return () => {
    s = (s * 16807) % 2147483647
    return (s - 1) / 2147483646
  }
}

export default function createTimer(context: Context): ContactVersion {
  const { gl, stage, coarse, line, card, pointer } = context
  const { renderer } = gl
  const { small, roll } = keeperSources()
  const keeperFiles = new Set(small.map((source) => source.src))
  const sources = [...small, ...roll.filter((source) => !keeperFiles.has(source.src)).slice(0, PRINTS - small.length)]
  const { pictures, dispose: disposePictures } = loadPictures(gl, sources, coarse ? 640 : 1024, '#d8dbe2')

  const scene = new THREE.Scene()
  const camera = new THREE.OrthographicCamera(0, 1, 0, -1, -10, 10)
  const geometry = new THREE.PlaneGeometry(1, 1)
  const random = seeded(7)
  const prints: Print[] = pictures.map((picture, i) => {
    const material = new THREE.ShaderMaterial({
      uniforms: {
        uMap: { value: picture.texture },
        uWin: { value: new THREE.Vector4(0, 0, 1, 1) },
        uSize: { value: new THREE.Vector2(1, 1) },
        uMargin: { value: MARGIN },
        uMotion: { value: new THREE.Vector2() },
        uSat: { value: 1 },
        uBurn: { value: 0 },
        uAlpha: { value: 1 },
      },
      vertexShader,
      fragmentShader,
      transparent: true,
      premultipliedAlpha: true,
      depthTest: false,
      depthWrite: false,
    })
    const mesh = new THREE.Mesh(geometry, material)
    mesh.renderOrder = i
    mesh.visible = false
    scene.add(mesh)
    return {
      mesh,
      material,
      picture,
      slot: { x: 0, y: 0, width: 1, height: 1, rotation: 0, depth: 0.5 + random() },
      from: { x: 0, y: 0, rotation: 0 },
      arrive: 0,
      blast: 0,
      beat: Math.floor((i * BEATS) / PRINTS),
      push: { x: 0, y: 0 },
      last: null,
    }
  })

  // The count, the lamp, the empty spot and the flash.
  const marks = hudElement(
    context,
    'timer__hud',
    `<p class="chud chud--tl">Self-timer ▸ 10 s</p>
     <p class="chud chud--tr timer__group">Group ▸ 00 / ${pad(PRINTS)}</p>
     <p class="chud chud--bl">${hint('Move: they’ll make room', 'Touch: they’ll make room', coarse)}</p>
     <div class="timer__lamp chud"><i></i>Timer</div>
     <div class="timer__count"></div>`,
  )
  const lamp = marks.querySelector<HTMLElement>('.timer__lamp i')!
  const group = marks.querySelector<HTMLElement>('.timer__group')!
  const countBox = marks.querySelector<HTMLElement>('.timer__count')!
  const slotMark = createCorners('timer__slot', marks)
  slotMark.update(null, 0)
  const you = document.createElement('span')
  you.className = 'timer__you chud'
  you.textContent = 'You'
  const slotElement = marks.querySelector<HTMLElement>('.timer__slot')!
  slotElement.append(you)
  const ghost = document.createElement('div')
  ghost.className = 'timer__ghost'
  marks.append(ghost)
  const flash = document.createElement('div')
  flash.className = 'timer__flash'
  Object.assign(flash.style, { position: 'absolute', inset: '0', background: '#fff', opacity: '0' })
  marks.append(flash)
  marks.style.opacity = '0'

  // Lay the crowd out on a grid with the middle cell empty: five by three, or three by five when tall.
  let slot: Box = { left: 0, top: 0, width: 0, height: 0 }
  function layout() {
    const tall = gl.height > gl.width
    const cols = tall ? 3 : 5
    const rows = tall ? 5 : 3
    const cellW = gl.width / cols
    const cellH = gl.height / rows
    const middle = Math.floor((cols * rows) / 2)
    const cells = Array.from({ length: cols * rows }, (_, i) => i).filter((i) => i !== middle)
    const order = seeded(11)
    // A fixed shuffle, so the crowd fills in from all over.
    for (let i = cells.length - 1; i > 0; i--) {
      const j = Math.floor(order() * (i + 1))
      ;[cells[i], cells[j]] = [cells[j], cells[i]]
    }
    const jitter = seeded(23)
    prints.forEach((print, i) => {
      const cell = cells[i]
      const cx = (cell % cols) * cellW + cellW / 2 + (jitter() - 0.5) * cellW * 0.14
      const cy = Math.floor(cell / cols) * cellH + cellH / 2 + (jitter() - 0.5) * cellH * 0.14
      const scale = 1.04 + jitter() * 0.1
      print.slot.x = cx
      print.slot.y = cy
      print.slot.width = cellW * scale
      print.slot.height = cellH * scale
      print.slot.rotation = (jitter() - 0.5) * 0.16
      // Fly in from the edge nearest the cell, past it.
      const dx = cx - gl.width / 2
      const dy = cy - gl.height / 2
      const far = Math.hypot(gl.width, gl.height) * 0.75 / Math.max(Math.hypot(dx, dy), 1)
      print.from.x = gl.width / 2 + dx * far + (jitter() - 0.5) * 200
      print.from.y = gl.height / 2 + dy * far + (jitter() - 0.5) * 200
      print.from.rotation = (jitter() - 0.5) * 1.3
      const uniforms = print.material.uniforms
      uniforms.uSize.value.set(print.slot.width, print.slot.height)
      print.mesh.scale.set(print.slot.width + MARGIN * 2, print.slot.height + MARGIN * 2, 1)
    })
    const insetX = cellW * 0.08
    const insetY = cellH * 0.08
    slot = {
      left: (middle % cols) * cellW + insetX,
      top: Math.floor(middle / cols) * cellH + insetY,
      width: cellW - insetX * 2,
      height: cellH - insetY * 2,
    }
    camera.right = gl.width
    camera.bottom = -gl.height
    camera.updateProjectionMatrix()
  }

  /** The crop of a photo that covers its print. */
  function cover(print: Print) {
    const { picture } = print
    const border = Math.max(3, Math.min(print.slot.width, print.slot.height) * 0.035)
    const w = print.slot.width - border * 2
    const h = print.slot.height - border * 2
    const scale = Math.max(w / picture.width, h / picture.height)
    const sx = w / (picture.width * scale)
    const sy = h / (picture.height * scale)
    print.material.uniforms.uWin.value.set((1 - sx) / 2, (1 - sy) / 2, sx, sy)
  }

  function resize() {
    layout()
  }
  resize()

  // The count: each number drops in as the last is flung off.
  let shown = -1
  let current: HTMLElement | null = null
  function showCount(n: number, immediate: boolean) {
    if (n === shown) return
    shown = n
    const old = current
    if (old) {
      gsap.killTweensOf(old)
      if (immediate) old.remove()
      else
        gsap.to(old, {
          yPercent: 55,
          xPercent: (Math.random() - 0.5) * 60,
          rotation: (Math.random() - 0.5) * 50,
          scale: 0.7,
          opacity: 0,
          filter: 'blur(14px)',
          duration: 0.32,
          ease: 'power3.in',
          onComplete: () => old.remove(),
        })
    }
    current = null
    if (n <= 0) return
    const next = document.createElement('span')
    next.textContent = String(n)
    countBox.append(next)
    current = next
    if (!immediate)
      gsap.fromTo(
        next,
        { yPercent: -70, scaleY: 1.4, opacity: 0, filter: 'blur(16px)' },
        { yPercent: 0, scaleY: 1, opacity: 1, filter: 'blur(0px)', duration: 0.5, ease: 'expo.out' },
      )
  }

  // Beats: the count falls and the crowd fills in.
  let beat = -1
  function setBeat(next: number, immediate: boolean) {
    if (next === beat) return
    const forward = next > beat
    beat = next
    showCount(beat < 0 ? 10 : BEATS - beat, immediate)
    prints.forEach((print) => {
      const on = print.beat <= beat
      if ((print.arrive > 0.5) === on && !gsap.isTweening(print)) return
      gsap.killTweensOf(print, 'arrive')
      if (immediate) print.arrive = on ? 1 : 0
      else if (on) gsap.to(print, { arrive: 1, duration: 0.8, ease: 'expo.out', delay: Math.random() * 0.12 })
      else gsap.to(print, { arrive: 0, duration: 0.4, ease: 'power3.in' })
    })
    if (!immediate && forward && beat >= 0) kick(stage, coarse ? 4 : 6, 0.28)
  }

  let landed = false
  let ending: gsap.core.Timeline | undefined
  let split: SplitText | undefined
  const allow = flashGate(500)
  let blinkClock = 0
  let shownGroup = ''
  let velocityLag = 0
  const tmp = new THREE.Vector2()
  const origin = new THREE.Vector2()
  const words = [...marks.querySelectorAll<HTMLElement>(':scope > .chud')]
  gsap.set(line, { opacity: 0 })
  showCount(10, true)

  function frame({ phase, velocity, dt }: FrameState) {
    if (!landed) {
      // A fling that skips a beat lands on the right count without playing each one.
      const next = beatOf(phase, BEATS)
      setBeat(next, Math.abs(next - beat) > 1)
    }

    // The lamp blinks faster as the count falls, and stays lit for the last two.
    const count = beat < 0 ? 10 : BEATS - beat
    blinkClock += dt / 1000
    const period = 0.3 + 0.07 * count
    const lit = landed ? false : count <= 2 || (blinkClock % period) / period < 0.5
    lamp.classList.toggle('is-lit', lit && phase.open > 0.4)
    marks.style.opacity = String(smoothstep(0.2, 0.7, phase.open))
    const wordsOn = landed ? '0' : '1'
    if (words[0].style.opacity !== wordsOn) words.forEach((word) => (word.style.opacity = wordsOn))

    // The empty spot and its label.
    let crowd = 0
    for (const print of prints) if (print.arrive > 0.5) crowd++
    slotMark.update(phase.open > 0.5 && !landed ? slot : null, dt)
    const groupText = `Group ▸ ${pad(crowd)} / ${pad(PRINTS)}`
    if (groupText !== shownGroup) group.textContent = shownGroup = groupText

    // Prints: in from their edge, shuffling away from the pointer, lagging the scroll, out with the flash.
    velocityLag += (velocity - velocityLag) * approach(dt, 140)
    const reach = coarse ? 200 : 280
    prints.forEach((print) => {
      const visible = print.arrive > 0.001 && print.blast < 0.999
      print.mesh.visible = visible
      if (!visible) {
        print.last = null
        return
      }
      let tx = 0
      let ty = 0
      if (pointer.active && !landed) {
        const dx = print.slot.x - pointer.x
        const dy = print.slot.y - pointer.y
        const d = Math.hypot(dx, dy)
        const k = Math.pow(clamp(1 - d / reach), 2) * (coarse ? 60 : 90)
        tx = (dx / Math.max(d, 1)) * k
        ty = (dy / Math.max(d, 1)) * k
      }
      const k = approach(dt, 90)
      print.push.x += (tx - print.push.x) * k
      print.push.y += (ty - print.push.y) * k

      const a = print.arrive
      // Blown straight out from the middle of the frame.
      const bx = print.slot.x - gl.width / 2
      const by = print.slot.y - gl.height / 2
      const blast = print.blast * print.blast * 1.6
      const x = lerp(print.from.x, print.slot.x, a) + print.push.x + bx * blast
      const y =
        lerp(print.from.y, print.slot.y, a) + print.push.y + by * blast - velocityLag * print.slot.depth * 26
      const rotation = lerp(print.from.rotation, print.slot.rotation, a) + print.blast * print.slot.depth * 1.2
      print.mesh.position.set(x, -y, 0)
      print.mesh.rotation.z = -rotation
      // Motion blur along the frame's travel, turned into the print's own frame.
      if (print.last) tmp.set(x - print.last.x, y - print.last.y).multiplyScalar(1.6)
      else tmp.set(0, 0)
      tmp.rotateAround(origin, -rotation)
      print.material.uniforms.uMotion.value.set(clamp(tmp.x, -160, 160), -clamp(tmp.y, -160, 160))
      print.last ??= { x, y }
      print.last.x = x
      print.last.y = y
      print.material.uniforms.uMap.value = print.picture.texture
      cover(print)
    })

    renderer.render(scene, camera)
  }

  function land(on: boolean, immediate: boolean): Landing {
    landed = on
    ending?.kill()
    split?.revert()
    split = undefined
    gsap.killTweensOf([line, ghost, flash])
    prints.forEach((print) => gsap.killTweensOf(print, 'blast'))
    const uniformsOf = (print: Print) => print.material.uniforms
    if (on) {
      context.stamp('Self-timer ▸ 10 s')
      setBeat(BEATS - 1, true)
    }
    if (immediate) {
      prints.forEach((print) => {
        print.blast = on ? 1 : 0
        uniformsOf(print).uBurn.value = 0
        uniformsOf(print).uSat.value = 1
      })
      showCount(on ? 0 : 1, true)
      gsap.set(line, { opacity: on ? 1 : 0 })
      gsap.set([ghost, flash], { opacity: 0 })
      return { delay: 0, enter: on ? 'fade' : 'rise' }
    }
    ending = gsap.timeline()
    if (!on) {
      showCount(1, false)
      ending.to(line, { opacity: 0, duration: 0.2 }, 0)
      ending.to(ghost, { opacity: 0, duration: 0.2 }, 0)
      prints.forEach((print) => ending!.to(print, { blast: 0, duration: 0.6, ease: 'expo.out' }, 0))
      return { delay: 0, enter: 'rise' }
    }
    // Zero: the flash fires and everything holds for a beat, burnt out and grey.
    showCount(0, false)
    if (allow()) ending.fromTo(flash, { opacity: 0.95 }, { opacity: 0, duration: 0.55, ease: 'power2.out' }, 0)
    ending.add(kick(stage, coarse ? 12 : 18, 0.5), 0)
    prints.forEach((print) => {
      const uniforms = uniformsOf(print)
      ending!.fromTo(uniforms.uBurn, { value: 1 }, { value: 0, duration: 0.5, ease: 'power2.out' }, 0)
      ending!.fromTo(uniforms.uSat, { value: 0.1 }, { value: 1, duration: 0.8, ease: 'power2.inOut' }, 0)
      // Then the crowd blows out of the frame, nearest the middle last.
      const distance = Math.hypot(print.slot.x - gl.width / 2, print.slot.y - gl.height / 2)
      const reach = Math.hypot(gl.width, gl.height) / 2
      ending!.to(print, { blast: 1, duration: 0.75, ease: 'power3.in' }, 0.28 + (1 - distance / reach) * 0.12)
    })
    // The empty spot opens into the form.
    const target = boxIn(card, stage)
    ending.set(ghost, { left: slot.left, top: slot.top, width: slot.width, height: slot.height, opacity: 0 }, 0)
    ending.to(ghost, { opacity: 1, duration: 0.12 }, 0.3)
    ending.to(
      ghost,
      { left: target.left, top: target.top, width: target.width, height: target.height, duration: 0.75, ease: 'expo.inOut' },
      0.4,
    )
    ending.to(ghost, { opacity: 0, duration: 0.3 }, 1.35)
    // The line stamps in, letter by letter.
    ending.call(
      () => {
        split = SplitText.create(line, { type: 'chars', aria: 'auto' })
        gsap.set(line, { opacity: 1 })
        gsap.from(split.chars, {
          opacity: 0,
          scale: 2.4,
          rotation: () => (Math.random() - 0.5) * 16,
          duration: 0.45,
          ease: 'back.out(2)',
          stagger: 0.035,
          onComplete: () => {
            split?.revert()
            split = undefined
          },
        })
      },
      [],
      0.75,
    )
    return { delay: 1.1, enter: 'fade' }
  }

  return {
    mood: 'light',
    drawsLine: false,
    frame,
    land,
    send() {
      // Another flash, for the photo just taken.
      if (!allow()) return
      gsap.fromTo(flash, { opacity: 0.8 }, { opacity: 0, duration: 0.45, ease: 'power2.out' })
      kick(stage, 6, 0.3)
    },
    resize,
    destroy() {
      ending?.kill()
      split?.revert()
      gsap.killTweensOf([line, ghost, flash, ...prints])
      if (current) gsap.killTweensOf(current)
      gsap.set(line, { clearProps: 'opacity' })
      slotMark.destroy()
      marks.remove()
      prints.forEach((print) => print.material.dispose())
      geometry.dispose()
      disposePictures()
      context.stamp('')
    },
  }
}
