interface InstallPrompt extends Event {
  prompt: () => Promise<unknown>
}

let waiting = $state.raw<InstallPrompt>()

export function watchInstallPrompt(): void {
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault()
    waiting = event as InstallPrompt
  })
  window.addEventListener('appinstalled', () => waiting = undefined)
}

export function canInstall(): boolean {
  return waiting !== undefined
}

export async function install(): Promise<void> {
  const prompt = waiting
  waiting = undefined
  await prompt?.prompt()
}
