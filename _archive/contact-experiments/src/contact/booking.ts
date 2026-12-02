/**
 * The booking form. There is no server: sending builds an email in the
 * visitor's own mail app. Runs with or without the motion.
 */

export interface Booking {
  type: string
  /** `YYYY-MM-DD`, or null when not sure yet. */
  date: string | null
  name: string
  words: string
}

/** "Sat 14 Feb 2027" from `2027-02-14`, read as a local date. */
export function formatDate(value: string) {
  const [year, month, day] = value.split('-').map(Number)
  const date = new Date(year, month - 1, day)
  const weekday = date.toLocaleDateString('en-GB', { weekday: 'short' })
  const rest = date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
  return `${weekday} ${rest}`
}

/** A mailto link with the request written out. Lines end in CRLF, as mail expects. */
export function buildMailto(address: string, booking: Booking) {
  const when = booking.date ? formatDate(booking.date) : 'Not sure yet'
  const subject = `Booking: ${booking.type}, ${when}`
  const lines = [
    'Hi photoism,',
    '',
    `I'd like to book a ${booking.type.toLowerCase()} shoot.`,
    '',
    `When: ${when}`,
    `Name: ${booking.name}`,
  ]
  if (booking.words) lines.push('', booking.words)
  const body = lines.join('\r\n')
  return `mailto:${address}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`
}

/** Today as `YYYY-MM-DD` in local time. */
function today() {
  const now = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

/**
 * Wires the form and the copy button. `onSend` runs once a valid request is
 * handed to the mail app, for the live version's flourish.
 */
export function setupBooking(root: HTMLElement, onSend: () => void) {
  const form = root.querySelector<HTMLFormElement>('.booking')!
  const address = form.dataset.address!
  const types = [...form.querySelectorAll<HTMLInputElement>('input[name="type"]')]
  const typeError = form.querySelector<HTMLElement>('#booking-type-error')!
  const date = form.querySelector<HTMLInputElement>('#booking-date')!
  const unsure = form.querySelector<HTMLInputElement>('input[name="unsure"]')!
  const name = form.querySelector<HTMLInputElement>('#booking-name')!
  const nameError = form.querySelector<HTMLElement>('#booking-name-error')!
  const words = form.querySelector<HTMLTextAreaElement>('#booking-words')!
  const submit = form.querySelector<HTMLButtonElement>('.booking__submit')!
  const status = form.querySelector<HTMLElement>('.booking__status')!
  const copy = root.querySelector<HTMLButtonElement>('.contact__copy')!
  const copyLabel = copy.querySelector<HTMLElement>('.contact__copy-label')!

  const listeners = new AbortController()
  const { signal } = listeners

  // The script gives better messages than the browser's own.
  form.noValidate = true
  date.min = today()

  function showError(inputs: HTMLInputElement[], message: HTMLElement, text: string) {
    message.textContent = text
    inputs.forEach((input) => input.setAttribute('aria-invalid', text ? 'true' : 'false'))
  }
  const typeValid = () => types.some((input) => input.checked)
  const nameValid = () => name.value.trim().length > 0

  types.forEach((input) =>
    input.addEventListener('change', () => showError(types, typeError, ''), { signal }),
  )
  // Errors clear as soon as they are fixed, and only come back on the next send.
  name.addEventListener(
    'input',
    () => {
      if (nameValid()) showError([name], nameError, '')
    },
    { signal },
  )
  unsure.addEventListener(
    'change',
    () => {
      date.disabled = unsure.checked
    },
    { signal },
  )

  let busy: number | undefined
  form.addEventListener(
    'submit',
    (event) => {
      event.preventDefault()
      if (busy !== undefined) return
      const okType = typeValid()
      const okName = nameValid()
      showError(types, typeError, okType ? '' : 'Pick what we’re shooting.')
      showError([name], nameError, okName ? '' : 'Tell us who’s asking.')
      if (!okType) {
        types[0].focus()
        return
      }
      if (!okName) {
        name.focus()
        return
      }

      const booking: Booking = {
        type: types.find((input) => input.checked)!.value,
        date: !unsure.checked && date.value ? date.value : null,
        name: name.value.trim(),
        words: words.value.trim(),
      }
      // Not `disabled`: that would drop keyboard focus from the button.
      submit.setAttribute('aria-disabled', 'true')
      status.textContent = `Opening your email app… If nothing opens, write to ${address}.`
      onSend()
      location.href = buildMailto(address, booking)
      busy = window.setTimeout(() => {
        busy = undefined
        submit.removeAttribute('aria-disabled')
      }, 900)
    },
    { signal },
  )

  let copied: number | undefined
  copy.addEventListener(
    'click',
    async () => {
      let ok = false
      try {
        await navigator.clipboard.writeText(address)
        ok = true
      } catch {
        // No clipboard access: select the address so it can be copied by hand.
        const link = root.querySelector('.contact__email')!
        const range = document.createRange()
        range.selectNodeContents(link)
        const selection = getSelection()
        selection?.removeAllRanges()
        selection?.addRange(range)
      }
      copy.classList.toggle('is-copied', ok)
      copyLabel.textContent = ok ? 'Copied' : 'Press Ctrl+C'
      status.textContent = ok ? `${address} copied.` : 'The address is selected. Copy it with your keyboard.'
      clearTimeout(copied)
      copied = window.setTimeout(() => {
        copy.classList.remove('is-copied')
        copyLabel.textContent = 'Copy address'
      }, 2200)
    },
    { signal },
  )

  return () => {
    listeners.abort()
    clearTimeout(busy)
    clearTimeout(copied)
    form.noValidate = false
  }
}
