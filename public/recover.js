(() => {
  const ATTEMPTS = 'recover-attempts'
  const DELAYS = [1000, 3000, 10_000]
  const STABLE = 60_000
  let failed = false

  const own = url => url.startsWith(`${location.origin}/assets/`)

  function retry() {
    if (failed)
      return
    failed = true
    const attempts = Number(sessionStorage.getItem(ATTEMPTS))
    if (attempts >= DELAYS.length)
      return
    sessionStorage.setItem(ATTEMPTS, String(attempts + 1))
    setTimeout(() => location.reload(), DELAYS[attempts])
  }

  addEventListener('error', ({ target }) => {
    if (target instanceof HTMLScriptElement && own(target.src))
      retry()
  }, true)

  addEventListener('load', () => {
    const links = [
      ...document.querySelectorAll('link[rel="stylesheet"]'),
    ].filter(link => own(link.href))
    if (!links.every(link => link.sheet?.cssRules.length))
      retry()
    setTimeout(() => {
      if (!failed)
        sessionStorage.removeItem(ATTEMPTS)
    }, STABLE)
  })
})()
