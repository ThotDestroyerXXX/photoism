import gsap from 'gsap'

/** Click or press Enter on an album photo to see it large; close to return to it. */
export function setupAlbum(): () => void {
  const dialog = document.querySelector<HTMLDialogElement>('.lightbox')!
  const photo = dialog.querySelector<HTMLImageElement>('.lightbox__photo')!
  const closeButton = dialog.querySelector<HTMLButtonElement>('.lightbox__close')!
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')
  const listeners = new AbortController()
  const { signal } = listeners
  let source: HTMLButtonElement | undefined
  let closing = false

  // The transform that lays the large photo over its place in the album.
  const fromSource = () => {
    const from = source!.getBoundingClientRect()
    const to = photo.getBoundingClientRect()
    return {
      x: from.x + from.width / 2 - (to.x + to.width / 2),
      y: from.y + from.height / 2 - (to.y + to.height / 2),
      scale: from.width / to.width,
    }
  }

  const open = async (button: HTMLButtonElement) => {
    if (dialog.open) return
    source = button
    closing = false
    const small = button.querySelector('img')!
    const large = button.dataset.large!

    // Show the cached page image at once, then swap in the large one.
    gsap.set(photo, { clearProps: 'all' })
    photo.src = small.currentSrc || small.src
    photo.alt = small.alt
    // Keep the proportions of the full photo, at the largest size that fits.
    const ratio = small.width && small.naturalHeight ? small.naturalWidth / small.naturalHeight : 1.5
    photo.style.width = `min(100%, calc((100svh - 6rem) * ${ratio}))`
    photo.style.aspectRatio = String(ratio)

    document.documentElement.classList.add('has-lightbox')
    document.dispatchEvent(new CustomEvent('lightbox-open'))
    dialog.showModal()
    if (!reducedMotion.matches) {
      gsap.from(photo, { ...fromSource(), duration: 0.55, ease: 'power3.out' })
    }

    const full = new Image()
    full.src = large
    await full.decode().catch(() => {})
    if (source === button && dialog.open && full.naturalWidth) photo.src = large
  }

  const finish = () => {
    dialog.close()
  }

  const close = () => {
    if (!dialog.open || closing) return
    closing = true
    if (reducedMotion.matches) return finish()
    gsap.to(photo, { ...fromSource(), duration: 0.35, ease: 'power2.inOut', onComplete: finish })
  }

  document.querySelectorAll<HTMLButtonElement>('.mount').forEach((button) => {
    button.addEventListener('click', () => open(button), { signal })
  })

  // Clicking anywhere in the dialog closes it: the photo, the backdrop or the button.
  dialog.addEventListener('click', close, { signal })
  dialog.addEventListener(
    'cancel',
    (event) => {
      event.preventDefault()
      close()
    },
    { signal },
  )
  dialog.addEventListener(
    'close',
    () => {
      document.documentElement.classList.remove('has-lightbox')
      document.dispatchEvent(new CustomEvent('lightbox-close'))
      source?.focus({ preventScroll: true })
      closeButton.blur()
    },
    { signal },
  )

  return () => {
    listeners.abort()
    gsap.killTweensOf(photo)
    if (dialog.open) dialog.close()
    document.documentElement.classList.remove('has-lightbox')
  }
}
