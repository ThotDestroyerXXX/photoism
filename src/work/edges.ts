import gsap from 'gsap'

/** Frames on a roll: edge numbers count 01 to 36, then start again. */
const ROLL = 36
/** Clear film around labels, the heading and the hint, in pixels. */
const CLEAR = 26

interface Slot {
  element: HTMLSpanElement
  /** Position along the strip, from the bottom of the screen up, of the label's centre. */
  at: number
  width: number
  /** Once let go, where the label sits on the film, so it runs off with it while it blurs. */
  film: number | null
  shown: boolean
}

interface Strip {
  element: HTMLDivElement
  marks: { element: HTMLSpanElement; frame: number }[]
  slots: [Slot, Slot]
  /** Half a frame between the two edges, like the A numbers on film. */
  offset: number
  suffix: string
  prefix: string
}

/**
 * Film-edge print: two strips of sideways text up the left and right edges,
 * reading upward. Frame marks run with the wall like film through a camera;
 * the current keeper's label is printed level with it and changes by pulling
 * focus. The section heading is the first mark on the left strip, the hint the
 * last on the right.
 */
export function createEdges(stage: HTMLElement, heading: HTMLElement, hintText: string) {
  const strips: Strip[] = (['left', 'right'] as const).map((side) => {
    const element = document.createElement('div')
    element.className = `edge edge--${side}`
    element.setAttribute('aria-hidden', 'true')
    stage.append(element)
    const slot = (): Slot => {
      const label = document.createElement('span')
      label.className = 'edge__label'
      element.append(label)
      return { element: label, at: 0, width: 0, film: null, shown: false }
    }
    return {
      element,
      marks: [],
      slots: [slot(), slot()],
      offset: side === 'left' ? 0 : 0.5,
      prefix: side === 'left' ? '▸ ' : '',
      suffix: side === 'left' ? '' : 'A',
    }
  })
  const [left, right] = strips

  const hint = document.createElement('span')
  hint.className = 'edge__hint'
  hint.textContent = hintText
  right.element.append(hint)

  let height = 1
  let inset = 16
  let pitch = 150
  let markWidth = 40
  let hintShown = true
  let current = 0
  let key = ''
  let run = 0

  /** Rebuilds the mark pools for a stage `h` pixels tall. */
  function layout(h: number, coarse: boolean) {
    height = h
    pitch = coarse ? 118 : 150
    inset = parseFloat(getComputedStyle(stage).getPropertyValue('--edge-inset')) || 16
    const count = Math.ceil(height / pitch) + 3
    for (const strip of strips) {
      strip.element.style.width = `${height}px`
      strip.marks.forEach(({ element }) => element.remove())
      strip.marks = Array.from({ length: count }, () => {
        const element = document.createElement('span')
        element.className = 'edge__mark'
        strip.element.prepend(element)
        return { element, frame: Number.NaN }
      })
    }
    left.marks[0].element.textContent = '▸ 00'
    markWidth = left.marks[0].element.offsetWidth || 40
  }

  /** Stretches along a strip that stay clear of marks: [from, to] pairs. */
  function clearings(strip: Strip) {
    const ranges: [number, number][] = []
    if (strip === left) ranges.push([0, inset + heading.offsetWidth + CLEAR])
    if (strip === right && hintShown) ranges.push([height - inset - hint.offsetWidth - CLEAR, height])
    for (const slot of strip.slots) {
      if (slot.shown) ranges.push([slot.at - slot.width / 2 - CLEAR, slot.at + slot.width / 2 + CLEAR])
    }
    return ranges
  }

  /**
   * Per frame. `filmRun` is how far the wall has run, in pixels; `level` is the
   * current keeper's centre, in pixels from the top of the stage, or null.
   */
  function update(filmRun: number, level: number | null) {
    run = filmRun
    for (const strip of strips) {
      // Keep the label beside its keeper, but whole and clear of the heading and hint.
      const live = strip.slots[current]
      if (live.shown && level !== null) {
        const low = strip === left ? inset + heading.offsetWidth + CLEAR * 2 : inset
        const high = strip === right && hintShown ? height - inset - hint.offsetWidth - CLEAR * 2 : height - inset
        const half = live.width / 2
        live.at = Math.min(high - half, Math.max(low + half, height - level))
      }
      for (const slot of strip.slots) {
        if (slot.film !== null) slot.at = slot.film + run
        slot.element.style.transform = `translate3d(${(slot.at - slot.width / 2).toFixed(1)}px, 0, 0)`
      }

      // Marks: frame k sits at run - k * pitch, so the film moves up as the wall does.
      const ranges = clearings(strip)
      const first = Math.ceil((run - height) / pitch - strip.offset) - 1
      strip.marks.forEach((mark, j) => {
        const frame = first + j
        const at = run - (frame + strip.offset) * pitch
        if (mark.frame !== frame) {
          mark.frame = frame
          const number = String((((frame % ROLL) + ROLL) % ROLL) + 1).padStart(2, '0')
          mark.element.textContent = `${strip.prefix}${number}${strip.suffix}`
        }
        const cleared = ranges.some(([from, to]) => at + markWidth > from && at < to)
        mark.element.classList.toggle('is-cleared', cleared || at < 0 || at + markWidth > height)
        mark.element.style.transform = `translate3d(${at.toFixed(1)}px, 0, 0)`
      })
    }
  }

  /** Prints a new label (left and right texts), pulling focus from the old one; null clears. */
  function label(texts: [string, string] | null) {
    const next = texts ? texts.join('|') : ''
    if (next === key) return
    key = next
    const previous = current
    current = 1 - current
    strips.forEach((strip, i) => {
      const old = strip.slots[previous]
      if (old.shown) {
        // Let go: it stays printed on the film and runs off with it as it blurs.
        old.film = old.at - run
        gsap.to(old.element, {
          opacity: 0,
          filter: 'blur(8px)',
          duration: 0.4,
          ease: 'power2.out',
          overwrite: true,
          onComplete: () => {
            old.shown = false
          },
        })
      }
      const slot = strip.slots[current]
      gsap.killTweensOf(slot.element)
      slot.film = null
      slot.shown = !!texts
      if (!texts) return
      slot.element.textContent = texts[i]
      slot.width = slot.element.offsetWidth
      gsap.fromTo(
        slot.element,
        { opacity: 0, filter: 'blur(10px)' },
        { opacity: 1, filter: 'blur(0px)', duration: 0.6, ease: 'power2.out', clearProps: 'filter' },
      )
    })
  }

  return {
    layout,
    update,
    label,
    hideHint() {
      if (!hintShown) return
      hintShown = false
      hint.classList.add('is-gone')
    },
    destroy() {
      strips.forEach((strip) => {
        strip.slots.forEach((slot) => gsap.killTweensOf(slot.element))
        strip.element.remove()
      })
    },
  }
}
