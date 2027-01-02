export interface Paced {
  call: () => void
  flush: () => void
}

export function paced(interval: number, run: () => void): Paced {
  let resting = false
  let wanted = false

  function start() {
    wanted = false
    resting = true
    setTimeout(() => {
      resting = false
      if (wanted)
        start()
    }, interval)
    run()
  }

  return {
    call() {
      if (resting)
        wanted = true
      else
        start()
    },
    flush() {
      if (!wanted)
        return
      wanted = false
      run()
    },
  }
}
