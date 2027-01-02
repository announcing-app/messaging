<script lang='ts'>
  import type { RoomSession, SetupOptionsResponse } from '../../shared/api.ts'
  import type { Prepared } from '../lib/entry.ts'
  import type { CreatedPasskey } from '../lib/passkey.ts'
  import { onMount } from 'svelte'
  import { NOTICE_PERIOD, QUIET_PERIOD } from '../../shared/lifetime.ts'
  import { ApiError } from '../lib/api.ts'
  import { createCreatorPasskey, discardPasskey, finishSetup, isFresh, prepareSetup, readKeyMaterial } from '../lib/entry.ts'
  import { passkeyNotice } from '../lib/notices.ts'
  import { passkeysAvailable } from '../lib/passkey.ts'
  import { m } from '../paraglide/messages.js'
  import Notice from './Notice.svelte'

  const { roomId, setupToken, onDone }: {
    roomId: string
    setupToken: string
    onDone: (session: RoomSession) => void
  } = $props()

  type Phase = 'loading' | 'ready' | 'working' | 'confirm' | 'unavailable'

  const UNJOINED_DAYS = (QUIET_PERIOD.unjoined + NOTICE_PERIOD.unjoined) / (24 * 60 * 60 * 1000)

  const available = passkeysAvailable()
  let phase = $state<Phase>('loading')
  let message = $state<string>()
  let roomName = $state<string>()
  let setup: Prepared<SetupOptionsResponse> | undefined
  let created: CreatedPasskey | undefined

  function failed(error: unknown) {
    setup = undefined
    created = undefined
    if (error instanceof ApiError && (error.code === 'setup_unavailable' || error.code === 'room_not_found')) {
      phase = 'unavailable'
      return
    }
    message = error instanceof ApiError
      ? m.error_generic()
      : passkeyNotice(error, m.error_passkey_cancelled())
    phase = 'ready'
  }

  function storeUnsupported(current: SetupOptionsResponse, passkey: CreatedPasskey) {
    discardPasskey(current.options.rp.id, passkey)
    created = undefined
    message = m.setup_store_unsupported()
    phase = 'ready'
  }

  async function prepare(): Promise<SetupOptionsResponse> {
    if (!isFresh(setup)) {
      setup = await prepareSetup(setupToken)
      roomName = setup.value.roomName
    }
    return setup.value
  }

  async function finish(current: SetupOptionsResponse, passkey: CreatedPasskey, keyMaterial: ArrayBuffer) {
    try {
      onDone(await finishSetup({
        roomId,
        setupToken,
        setup: current,
        created: passkey,
        keyMaterial,
      }))
    }
    catch (error) {
      failed(error)
    }
  }

  async function confirm() {
    if (!setup || !created)
      return
    const current = setup.value
    const passkey = created
    message = undefined
    phase = 'working'
    let keyMaterial: ArrayBuffer | undefined
    try {
      keyMaterial = await readKeyMaterial(current.options.rp.id, passkey)
    }
    catch (error) {
      message = passkeyNotice(error, m.error_passkey_cancelled())
      phase = 'confirm'
      return
    }
    if (!keyMaterial)
      return storeUnsupported(current, passkey)
    await finish(current, passkey, keyMaterial)
  }

  async function start() {
    message = undefined
    phase = 'working'
    let current: SetupOptionsResponse
    let passkey: CreatedPasskey
    try {
      current = await prepare()
      passkey = await createCreatorPasskey(current)
    }
    catch (error) {
      const keep = !(error instanceof ApiError)
      const kept = setup
      failed(error)
      if (keep)
        setup = kept
      return
    }
    created = passkey
    if (!passkey.prfEnabled)
      return storeUnsupported(current, passkey)
    if (passkey.prf)
      return await finish(current, passkey, passkey.prf)
    await confirm()
  }

  onMount(async () => {
    try {
      await prepare()
      phase = 'ready'
    }
    catch (error) {
      failed(error)
    }
  })
</script>

<div class='screen' data-testid='setup' data-phase={phase}>
  {#if phase === 'unavailable'}
    <Notice>{m.setup_unavailable()}</Notice>
  {:else}
    <header>
      {#if roomName}
        <p class='room' data-testid='room-name'>{roomName}</p>
      {/if}
      <h1>{m.setup_title()}</h1>
    </header>
    {#if phase === 'confirm'}
      <p>{m.setup_confirm_body()}</p>
    {:else}
      <p>{m.setup_body()}</p>
      <p>{m.setup_warning()}</p>
      <p>{m.setup_unjoined({ days: UNJOINED_DAYS })}</p>
    {/if}
    {#if !available}
      <Notice>{m.error_passkeys_missing()}</Notice>
    {:else if message}
      <Notice>{message}</Notice>
    {/if}
    {#if phase === 'confirm'}
      <button type='button' data-testid='confirm-passkey' onclick={confirm}>{m.setup_confirm_button()}</button>
    {:else}
      <button type='button' data-testid='create-passkey' disabled={phase !== 'ready' || !available} onclick={start}>{m.setup_button()}</button>
    {/if}
  {/if}
</div>

<style>
  .screen {
    display: grid;
    gap: 1rem;
  }

  h1 {
    margin: 0;
    font-size: 1.5rem;
  }

  p {
    margin: 0;
    color: var(--color-text-muted);
  }

  .room {
    color: var(--color-text);
    font-weight: 600;
  }
</style>
