import '@fontsource-variable/geist/wght.css'
import '@fontsource-variable/geist-mono/wght.css'
import './style.css'
import './work/work.css'
import gsap from 'gsap'
import { ScrollTrigger } from 'gsap/ScrollTrigger'
import { SplitText } from 'gsap/SplitText'
import { frames, preloadFrame } from './hero/frames.ts'
import { createLens } from './hero/lens.ts'
import { runLoader } from './loader.ts'
import { setupIntro } from './motion/intro.ts'
import { setupScroll } from './motion/scroll.ts'
import { setupWork } from './work/flight.ts'

gsap.registerPlugin(ScrollTrigger, SplitText)
// A phone's address bar showing and hiding must not re-measure pinned sections.
ScrollTrigger.config({ ignoreMobileResize: true })

document.documentElement.classList.add('js')

const hero = document.querySelector<HTMLElement>('.hero')!
const lens = createLens(hero)
const cleanups: (() => void)[] = [lens.destroy]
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
    cleanups.push(setupScroll(lens), setupIntro(lens), setupWork(document.querySelector<HTMLElement>('.work')!))
    // The pinned strip adds height, so a link to a later part must be re-applied.
    ScrollTrigger.refresh()
    if (location.hash) document.querySelector(location.hash)?.scrollIntoView()
  },
)

import.meta.hot?.dispose(() => {
  disposed = true
  cleanups.forEach((cleanup) => cleanup())
})
