/** A keeper: one of the nine featured photos, read from the section's markup. */
export interface Keeper {
  link: HTMLAnchorElement
  image: HTMLImageElement
  /** The 960 px file, used for textures and as the viewer's first frame. */
  src: string
  width: number
  height: number
  title: string
  category: string
  photographer: string
}

/** A photo on the wall: a keeper (by index) or an outtake. */
export interface Frame {
  src: string
  width: number
  height: number
  /** Index into the keepers, or -1 for an outtake. */
  keeper: number
}

/**
 * Outtakes fill out the wall so the nine look chosen. They are
 * decoration only: no labels, no viewer. Credits are in CREDITS.md.
 */
const outtakes: Record<string, Omit<Frame, 'keeper'>> = {
  curls: { src: '/photos/curls.jpg', width: 500, height: 750 },
  streetSmile: { src: '/photos/street-smile.jpg', width: 960, height: 640 },
  lily: { src: '/photos/lily.jpg', width: 500, height: 750 },
  strawHat: { src: '/photos/straw-hat.jpg', width: 960, height: 639 },
  doorway: { src: '/photos/doorway.jpg', width: 500, height: 750 },
  goldenHour: { src: '/photos/golden-hour.jpg', width: 960, height: 657 },
  knit: { src: '/photos/knit.jpg', width: 500, height: 500 },
  freckles: { src: '/photos/freckles.jpg', width: 500, height: 750 },
  veil: { src: '/album/veil.jpg', width: 960, height: 638 },
  floralShirt: { src: '/album/floral-shirt.jpg', width: 960, height: 1439 },
  beachVeil: { src: '/album/beach-veil.jpg', width: 960, height: 560 },
  couple: { src: '/album/couple.jpg', width: 960, height: 641 },
  laughing: { src: '/photos/laughing.jpg', width: 500, height: 750 },
  scarf: { src: '/photos/scarf.jpg', width: 960, height: 720 },
  gaze: { src: '/photos/gaze.jpg', width: 960, height: 640 },
  turban: { src: '/photos/turban.jpg', width: 500, height: 764 },
  snowHood: { src: '/photos/snow-hood.jpg', width: 960, height: 638 },
  shutter: { src: '/photos/shutter.jpg', width: 960, height: 640 },
}

/** Wall order: numbers are keepers, names are outtakes. 27 photos, keepers spread among them. */
const ORDER: (number | keyof typeof outtakes)[] = [
  'curls', 0, 'streetSmile', 'lily', 1, 'strawHat', 'doorway',
  'goldenHour', 2, 'knit', 'freckles', 3, 'veil', 'floralShirt',
  'beachVeil', 4, 'couple', 5, 'laughing', 'scarf', 6,
  'gaze', 'turban', 7, 'snowHood', 'shutter', 8,
]

export function readKeepers(root: HTMLElement): Keeper[] {
  return [...root.querySelectorAll<HTMLElement>('.shot')].map((shot) => {
    const image = shot.querySelector('img')!
    return {
      link: shot.querySelector<HTMLAnchorElement>('.shot__open')!,
      image,
      src: image.getAttribute('src')!,
      // The attributes, not .width: in the live layout the image is clipped to 1 px.
      width: Number(image.getAttribute('width')),
      height: Number(image.getAttribute('height')),
      title: shot.querySelector('.shot__title')!.textContent!,
      category: shot.closest('.work__group')!.querySelector('h3')!.textContent!,
      photographer: shot.querySelector('.shot__by')!.textContent!,
    }
  })
}

export function readRoll(keepers: Keeper[]): Frame[] {
  return ORDER.map((item) => {
    if (typeof item === 'number') {
      const { src, width, height } = keepers[item]
      return { src, width, height, keeper: item }
    }
    return { ...outtakes[item], keeper: -1 }
  })
}
