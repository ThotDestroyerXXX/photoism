export interface Frame {
  category: string
  photographer: string
  alt: string
  src: string
  srcset: string
  /** Intrinsic size of the large file, used to map the focus point. */
  width: number
  height: number
  /** CSS object-position as fractions. */
  position: { x: number; y: number }
  /** Where the subject is, as fractions of the photo. */
  focus: { x: number; y: number }
}

const files = (name: string) => ({
  src: `/album/${name}.jpg`,
  srcset: `/album/${name}.jpg 960w, /album/${name}-large.jpg 1920w`,
})

export const frames: readonly Frame[] = [
  {
    ...files('beach-walk'),
    category: 'Portrait',
    photographer: 'Brooke Cagle',
    alt: 'Man in a denim jacket and red cap standing on a hazy beach',
    width: 1920,
    height: 1280,
    position: { x: 0.5, y: 0.35 },
    focus: { x: 0.51, y: 0.4 },
  },
  {
    ...files('cliff-vows'),
    category: 'Wedding',
    photographer: 'Brian Hartley',
    alt: 'Bride and groom embracing in front of a lake and tall rock cliffs',
    width: 1920,
    height: 1080,
    position: { x: 0.5, y: 0.5 },
    focus: { x: 0.51, y: 0.52 },
  },
  {
    ...files('light-beams'),
    category: 'Live',
    photographer: 'Daniel Robert',
    alt: 'Concert crowd with raised hands under fanned stage lights',
    width: 1920,
    height: 1280,
    position: { x: 0.5, y: 0.75 },
    focus: { x: 0.52, y: 0.76 },
  },
]

/** Fetches and decodes the same file the stage will pick for `sizes`. */
export function preloadFrame(frame: Frame, sizes: string) {
  const image = new Image()
  image.sizes = sizes
  image.srcset = frame.srcset
  image.src = frame.src
  // A failed photo is reported by the visible image's error handler.
  return image.decode().catch(() => {})
}
