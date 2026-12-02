import '@fontsource-variable/fraunces/opsz.css'
import '@fontsource-variable/fraunces/opsz-italic.css'
import './style.css'
import './album.css'
import gsap from 'gsap'
import { Draggable } from 'gsap/Draggable'
import { InertiaPlugin } from 'gsap/InertiaPlugin'
import { ScrollTrigger } from 'gsap/ScrollTrigger'
import { SplitText } from 'gsap/SplitText'
import { setupAlbum } from './motion/album.ts'
import { setupIntro } from './motion/intro.ts'
import { setupLight } from './motion/light.ts'
import { setupPrints } from './motion/prints.ts'
import { setupScene } from './motion/scene.ts'

gsap.registerPlugin(Draggable, InertiaPlugin, ScrollTrigger, SplitText)

const cleanups = [setupLight(), setupPrints(), setupScene(), setupAlbum(), setupIntro()]

import.meta.hot?.dispose(() => cleanups.forEach((cleanup) => cleanup()))
