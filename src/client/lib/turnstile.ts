const SCRIPT = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'

interface Turnstile {
  render: (container: HTMLElement, options: Record<string, unknown>) => string | undefined
  reset: (id: string) => void
  remove: (id: string) => void
}

export interface Challenge {
  reset: () => void
  remove: () => void
}

let loading: Promise<Turnstile> | undefined

function load(): Promise<Turnstile> {
  loading ??= new Promise<Turnstile>((resolve, reject) => {
    const script = document.createElement('script')
    script.src = SCRIPT
    script.onload = () => {
      const { turnstile } = window as unknown as { turnstile?: Turnstile }
      if (turnstile)
        resolve(turnstile)
      else
        reject(new Error('Turnstile did not start'))
    }
    script.onerror = () => reject(new Error('Turnstile could not be loaded'))
    document.head.append(script)
  })
  return loading
}

export async function showChallenge(container: HTMLElement, siteKey: string, onToken: (token: string | undefined) => void): Promise<Challenge> {
  const turnstile = await load()
  const id = turnstile.render(container, {
    'sitekey': siteKey,
    'size': 'flexible',
    'callback': (token: string) => onToken(token),
    'expired-callback': () => onToken(undefined),
    'error-callback': () => onToken(undefined),
  })
  if (id === undefined)
    throw new Error('Turnstile could not be shown')
  return {
    reset() {
      onToken(undefined)
      turnstile.reset(id)
    },
    remove: () => turnstile.remove(id),
  }
}
