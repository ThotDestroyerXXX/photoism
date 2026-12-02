import gsap from 'gsap'
import { ScrollTrigger } from 'gsap/ScrollTrigger'
import { SplitText } from 'gsap/SplitText'
import { scrollToY } from '../motion/scroll.ts'
import { createViewer, type Entry } from './viewer.ts'

const LIVE = '(prefers-reduced-motion: no-preference) and (min-height: 360px)'
/** Page scroll per photo, as a share of the screen height. */
const STEP = 0.55

/**
 * Selected work as a fly-through: each photo waits small and soft in the
 * distance, slams into focus, then blows past the viewer.
 */
export function setupWork(root: HTMLElement) {
  const find = <T extends Element>(selector: string) => root.querySelector<T>(selector)!
  const pin = find<HTMLElement>('.work__pin')
  const stage = find<HTMLElement>('.work__viewport')
  const count = find<HTMLElement>('.work__count')
  const groupName = find<HTMLElement>('.work__now-group')
  const nowShot = find<HTMLElement>('.work__now-shot')
  const nowTitle = find<HTMLElement>('.work__now-title')
  const nowBy = find<HTMLElement>('.work__now-by')
  const shots = [...root.querySelectorAll<HTMLElement>('.shot')]
  const links = shots.map((shot) => shot.querySelector<HTMLAnchorElement>('.shot__open')!)
  const total = shots.length

  const entries: Entry[] = shots.map((shot) => ({
    image: shot.querySelector('img')!,
    title: shot.querySelector('.shot__title')!.textContent!,
    category: shot.closest('.work__group')!.querySelector('h3')!.textContent!,
    photographer: shot.querySelector('.shot__by')!.textContent!,
  }))

  const listeners = new AbortController()
  const { signal } = listeners

  const corners = links.map((link) => {
    const element = document.createElement('span')
    element.className = 'shot__corners focus-corners'
    element.setAttribute('aria-hidden', 'true')
    element.innerHTML = '<i></i><i></i><i></i><i></i>'
    link.append(element)
    return element
  })

  // Set only while the fly-through is running.
  let goTo: ((index: number) => void) | undefined
  let trigger: ScrollTrigger | undefined

  /** Brings a photo to the front, by scrolling to its share of the pin. */
  function centre(index: number) {
    if (trigger) {
      scrollToY(trigger.start + ((index + 0.5) / total) * (trigger.end - trigger.start))
      goTo?.(index)
    } else {
      links[index].scrollIntoView({ block: 'center', behavior: 'instant' })
    }
  }

  const viewer = createViewer(document.querySelector<HTMLDialogElement>('.viewer')!, entries, (index) => {
    links[index].focus({ preventScroll: true })
    centre(index)
  })

  links.forEach((link, i) => {
    link.addEventListener(
      'click',
      (event) => {
        // Leave "open in a new tab" and friends to the browser.
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
        event.preventDefault()
        viewer.open(i)
      },
      { signal },
    )
    link.addEventListener(
      'focus',
      () => {
        // Keyboard only. Wait a frame so the browser's own focus scroll comes first.
        if (link.matches(':focus-visible')) requestAnimationFrame(() => centre(i))
      },
      { signal },
    )
  })

  // Fetch every photo shortly before the section arrives, so none pop in mid-flight.
  const near = new IntersectionObserver(
    ([entry]) => {
      if (!entry.isIntersecting) return
      entries.forEach(({ image }) => (image.loading = 'eager'))
      near.disconnect()
    },
    { rootMargin: '100% 0px' },
  )
  near.observe(root)

  const media = gsap.matchMedia()

  media.add(LIVE, () => {
    root.classList.add('is-live')

    // One number drives every photo: which one is at the front. -1 is before the first.
    const state = { position: -1 }
    let target = -1
    let shown = -1
    let entered = false
    let width = stage.clientWidth
    let height = stage.clientHeight

    function render() {
      shots.forEach((shot, i) => {
        const side = i % 2 ? 1 : -1
        const ahead = i - state.position
        let x: number, y: number, scale: number, rotation: number, opacity: number
        let blur = 0
        if (ahead >= 0) {
          // Waiting in the distance.
          const far = Math.min(ahead, 2)
          scale = 0.4 ** ahead
          x = side * far * 0.34 * width
          y = [-0.2, 0.18, -0.08][i % 3] * far * height
          rotation = side * far * 10
          opacity = ahead < 1 ? 1 - ahead * 0.35 : Math.max(0, 0.65 * (2 - ahead))
          blur = Math.min(ahead * 6, 9)
        } else {
          // Blowing past the viewer.
          const gone = -ahead
          scale = 1 + gone * 2.4
          x = -side * gone * 0.8 * width
          y = -gone * 0.14 * height
          rotation = -side * gone * 18
          opacity = Math.max(0, 1 - gone * 1.15)
        }
        gsap.set(shot, {
          xPercent: -50,
          yPercent: -50,
          x,
          y,
          scale,
          rotation,
          opacity,
          zIndex: 100 - Math.round(ahead * 10),
          filter: blur > 0.2 && opacity > 0 ? `blur(${blur.toFixed(1)}px)` : 'none',
        })
      })
    }

    /** Labels, counter and corners follow the photo being brought forward. */
    function label(index: number) {
      shots.forEach((shot, i) => {
        shot.classList.toggle('is-active', i === index)
        shot.style.pointerEvents = i === index ? 'auto' : 'none'
      })
      if (index < 0 || index === shown) return
      const entry = entries[index]
      const newGroup = entry.category !== groupName.textContent
      shown = index
      count.textContent = `0${index + 1} / 0${total}`
      nowTitle.textContent = entry.title
      nowBy.textContent = entry.photographer
      groupName.textContent = entry.category
      gsap.fromTo(
        nowShot,
        { yPercent: 90, opacity: 0 },
        { yPercent: 0, opacity: 1, duration: 0.45, ease: 'expo.out', overwrite: true },
      )
      if (newGroup) {
        gsap.fromTo(
          groupName,
          { x: 140, skewX: -22, opacity: 0 },
          { x: 0, skewX: 0, opacity: 1, duration: 0.6, ease: 'expo.out', overwrite: true },
        )
      }
    }

    goTo = (index: number) => {
      if (index === target) return
      target = index
      label(index)
      // The overshoot is the slam. A new target takes over from wherever this one is.
      gsap.to(state, { position: index, duration: 0.8, ease: 'back.out(1.25)', overwrite: true, onUpdate: render })
    }

    const wanted = () => {
      if (!entered) return -1
      return Math.min(total - 1, Math.max(0, Math.floor((trigger?.progress ?? 0) * total)))
    }
    const sync = () => {
      root.style.setProperty('--progress', String(trigger?.progress ?? 0))
      goTo!(wanted())
    }

    trigger = ScrollTrigger.create({
      trigger: pin,
      pin,
      start: 'top top',
      end: () => `+=${total * innerHeight * STEP}`,
      invalidateOnRefresh: true,
      anticipatePin: 1,
      onUpdate: sync,
      onRefresh: sync,
    })

    // The first photo rushes in as the section arrives, before it pins.
    ScrollTrigger.create({
      trigger: root,
      start: 'top 55%',
      end: 'max',
      onToggle: (self) => {
        entered = self.isActive || self.progress === 1
        sync()
      },
      onRefresh: (self) => {
        entered = self.isActive || self.progress === 1
        sync()
      },
    })

    const resize = new ResizeObserver(() => {
      width = stage.clientWidth
      height = stage.clientHeight
      render()
    })
    resize.observe(stage)

    const split = SplitText.create(find<HTMLElement>('h2'), { type: 'words', mask: 'words', aria: 'auto' })
    gsap.from(split.words, {
      yPercent: 105,
      duration: 0.6,
      stagger: 0.07,
      ease: 'expo.out',
      scrollTrigger: { trigger: root, start: 'top 70%', once: true },
      onComplete: () => split.revert(),
    })

    render()

    return () => {
      resize.disconnect()
      split.revert()
      gsap.killTweensOf([state, groupName, nowShot])
      gsap.set([...shots, groupName, nowShot], { clearProps: 'all' })
      shots.forEach((shot) => shot.classList.remove('is-active'))
      root.classList.remove('is-live')
      trigger = undefined
      goTo = undefined
    }
  })

  return () => {
    listeners.abort()
    near.disconnect()
    media.revert()
    viewer.destroy()
    corners.forEach((element) => element.remove())
  }
}
