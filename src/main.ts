import '@fontsource-variable/geist/wght.css'
import '@fontsource-variable/geist-mono/wght.css'
import './style.css'
import './work/work.css'
import './process/process.css'
import './contact/contact.css'
import gsap from 'gsap'
import { ScrollTrigger } from 'gsap/ScrollTrigger'
import { SplitText } from 'gsap/SplitText'
import { frames, preloadFrame } from './hero/frames.ts'
import { createLens } from './hero/lens.ts'
import { runLoader } from './loader.ts'
import { setupCursor } from './motion/cursor.ts'
import { setupIntro } from './motion/intro.ts'
import { setupScroll } from './motion/scroll.ts'
import { preloadContact, setupContact, showBooking } from './contact/setup.ts'
import { preloadProcess, setupProcess } from './process/setup.ts'
import { preloadWork, setupWork } from './work/setup.ts'

gsap.registerPlugin(ScrollTrigger, SplitText)
// A phone's address bar showing and hiding must not re-measure pinned sections.
ScrollTrigger.config({ ignoreMobileResize: true })

document.documentElement.classList.add('js')

// The wall's, the process's and the contact's code, and Three.js, download while the loader runs.
const workCode = preloadWork().catch(() => {})
const processCode = preloadProcess().catch(() => {})
const contactCode = preloadContact().catch(() => {})

const hero = document.querySelector<HTMLElement>('.hero')!
const lens = createLens(hero)
// The custom cursor runs from the first frame, over the loader too.
const cleanups: (() => void)[] = [lens.destroy, setupCursor()]
let disposed = false

// "Ready" means both typefaces and all three hero photos, so no shot has to wait.
const { sizes } = hero.querySelector<HTMLImageElement>('.stage__sharp img')!
void runLoader(
  [
    document.fonts.load("560 1em 'Geist Variable'"),
    document.fonts.load("400 1em 'Geist Mono Variable'"),
    ...frames.map((frame) => preloadFrame(frame, sizes)),
  ],
  () => {
    if (disposed) return
    cleanups.push(setupScroll(lens), setupIntro(lens))
    // Pins are created in page order: the wall, the process, then the contact.
    const keep = (cleanup: () => void) => {
      if (disposed) cleanup()
      else cleanups.push(cleanup)
    }
    void workCode
      .then(() => setupWork(document.querySelector<HTMLElement>('.work')!))
      // A failed wall must not keep the process from starting.
      .then(keep, () => {})
      .then(() => processCode)
      .then(() => (disposed ? undefined : setupProcess(document.querySelector<HTMLElement>('.process')!)))
      .then((cleanup) => {
        if (cleanup) keep(cleanup)
      })
      // A failed process must not keep the contact from starting.
      .catch(() => {})
      .then(() => contactCode)
      .then(() => (disposed ? undefined : setupContact(document.querySelector<HTMLElement>('.contact')!)))
      .then((cleanup) => {
        if (cleanup) keep(cleanup)
      })
      .catch(() => {})
      .then(() => {
        if (disposed) return
        // The pinned sections add height, so a link to a later part must be re-applied.
        ScrollTrigger.refresh()
        if (location.hash === '#contact') showBooking()
        else if (location.hash) document.querySelector(location.hash)?.scrollIntoView()
      })
  },
)

import.meta.hot?.dispose(() => {
  disposed = true
  cleanups.forEach((cleanup) => cleanup())
})
