import { approach, type Box } from './math.ts'

/** Focus corners over the page, in viewport pixels: the custom cursor or the keyboard focus mark. */
export function createCorners(className: string, parent: HTMLElement) {
  const element = document.createElement('div')
  element.className = `${className} focus-corners`
  element.setAttribute('aria-hidden', 'true')
  element.innerHTML = '<i></i><i></i><i></i><i></i>'
  parent.append(element)

  const box = { left: 0, top: 0, width: 0, height: 0 }
  let shown = false
  let fresh = true

  return {
    /** Eases toward `target`, or hides on null. The first frame after hiding jumps. */
    update(target: Box | null, dt: number, ms = 70) {
      if (!target) {
        if (shown) element.classList.remove('is-shown')
        shown = false
        fresh = true
        return
      }
      const k = fresh ? 1 : approach(dt, ms)
      fresh = false
      box.left += (target.left - box.left) * k
      box.top += (target.top - box.top) * k
      box.width += (target.width - box.width) * k
      box.height += (target.height - box.height) * k
      element.style.transform = `translate(${box.left.toFixed(1)}px, ${box.top.toFixed(1)}px)`
      element.style.width = `${box.width.toFixed(1)}px`
      element.style.height = `${box.height.toFixed(1)}px`
      // Short arms on a small box, the full 26 px once it frames a photo.
      element.style.setProperty('--arm', `${Math.min(26, Math.max(7, Math.min(box.width, box.height) * 0.2)).toFixed(1)}px`)
      if (!shown) element.classList.add('is-shown')
      shown = true
    },
    destroy() {
      element.remove()
    },
  }
}
