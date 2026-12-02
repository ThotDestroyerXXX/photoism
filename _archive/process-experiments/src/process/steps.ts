/** One step of the process, read from the section's markup. */
export interface Step {
  element: HTMLLIElement
  name: HTMLElement
  /** The 960 px file. */
  src: string
  /** The 1920 px file. */
  large: string
  width: number
  height: number
  /** Where the subject is, as fractions of the photo's width and height. */
  focus: { x: number; y: number }
}

export function readSteps(root: HTMLElement): Step[] {
  return [...root.querySelectorAll<HTMLLIElement>('.step')].map((element) => {
    const image = element.querySelector('img')!
    const [x, y] = (element.dataset.focus ?? '0.5 0.5').split(' ').map(Number)
    const large = image.srcset.split(',').map((entry) => entry.trim().split(' ')[0])
    return {
      element,
      name: element.querySelector('h3')!,
      src: image.getAttribute('src')!,
      large: large[large.length - 1] ?? image.getAttribute('src')!,
      // The attributes, not .width: in the live layout the image is clipped to 1 px.
      width: Number(image.getAttribute('width')),
      height: Number(image.getAttribute('height')),
      focus: { x, y },
    }
  })
}
