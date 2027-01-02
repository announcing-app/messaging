export const IDLE_AFTER = 2 * 60 * 1000

const INPUTS = [
  'pointerdown',
  'pointermove',
  'touchstart',
  'wheel',
  'keydown',
] as const

export interface Presence {
  present: () => boolean
  untouchedFor: () => number
  stop: () => void
}

export function watchPresence(onReturn: () => void): Presence {
  let lastInput = Date.now()
  let lastTouch = lastInput

  function present() {
    return document.visibilityState === 'visible' && Date.now() - lastInput < IDLE_AFTER
  }

  function noticed({ type }: Event) {
    const before = present()
    lastInput = Date.now()
    if (type !== 'visibilitychange')
      lastTouch = lastInput
    if (!before && present())
      onReturn()
  }

  for (const type of INPUTS)
    window.addEventListener(type, noticed, { passive: true })
  document.addEventListener('visibilitychange', noticed)

  return {
    present,
    untouchedFor: () => Date.now() - lastTouch,
    stop() {
      for (const type of INPUTS)
        window.removeEventListener(type, noticed)
      document.removeEventListener('visibilitychange', noticed)
    },
  }
}
