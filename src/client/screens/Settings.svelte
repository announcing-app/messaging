<script lang='ts'>
  import type { LegalLinks, PasskeysResponse, PassSummary } from '../../shared/api.ts'
  import type { NotificationState } from '../lib/notifications.ts'
  import type { CreatedPasskey } from '../lib/passkey.ts'
  import { onDestroy, onMount } from 'svelte'
  import { PASSKEY_LIMIT } from '../../shared/api.ts'
  import { ApiError, wasRefused } from '../lib/api.ts'
  import { discardPasskey, fetchPasses, fetchPasskeys, finishAddition, prepareAddition, prepareEntry, readKeyMaterial, readMasterKey, revokeOwnPass, signOutHere } from '../lib/entry.ts'
  import { passkeyNotice } from '../lib/notices.ts'
  import { createPasskey, passkeyFailure, passkeysAvailable } from '../lib/passkey.ts'
  import { m } from '../paraglide/messages.js'
  import Devices from './Devices.svelte'
  import HomeScreen from './HomeScreen.svelte'
  import Leave from './Leave.svelte'
  import Legal from './Legal.svelte'
  import Notice from './Notice.svelte'
  import Notifications from './Notifications.svelte'
  import Profile from './Profile.svelte'

  const { roomId, userId, legal, notifications, showSteps, onNotifications, onBack, onLeft, onSignedOut }: {
    roomId: string
    userId: string
    legal: LegalLinks
    notifications: NotificationState | undefined
    showSteps: boolean
    onNotifications: (value: NotificationState) => void
    onBack: () => void
    onLeft: () => void
    onSignedOut: () => void
  } = $props()

  type Phase = 'ready' | 'working' | 'confirm'

  interface Pending {
    masterKey: Uint8Array<ArrayBuffer>
    created: CreatedPasskey
  }

  const available = passkeysAvailable()
  let phase = $state<Phase>('ready')
  let passkeys = $state<PasskeysResponse>()
  let message = $state<string>()
  let added = $state(false)
  let passes = $state<PassSummary[]>()
  let revoking = $state(false)
  let pending: Pending | undefined
  let gone = false

  const full = $derived(passkeys !== undefined && passkeys.count >= passkeys.limit)

  function stop(notice: string | undefined) {
    pending?.masterKey.fill(0)
    pending = undefined
    message = notice
    phase = 'ready'
  }

  function apiNotice(error: ApiError): string {
    if (error.code === 'passkey_limit')
      return m.passkeys_limit({ limit: passkeys?.limit ?? PASSKEY_LIMIT })
    return error.code === 'unknown_credential'
      ? m.enter_unknown_passkey()
      : m.error_generic()
  }

  async function finish(current: Pending, keyMaterial: ArrayBuffer) {
    try {
      passkeys = await finishAddition({
        roomId,
        userId,
        ...current,
        keyMaterial,
      })
      added = true
      stop(undefined)
    }
    catch (error) {
      if (wasRefused(error)) {
        discardPasskey(current.created)
        stop(apiNotice(error))
        return
      }
      stop(m.passkeys_unsure())
      fetchPasskeys().then(value => passkeys = value).catch(() => {})
    }
  }

  function storeUnsupported(current: Pending) {
    discardPasskey(current.created)
    stop(m.setup_store_unsupported())
  }

  async function confirm() {
    const current = pending
    if (!current)
      return
    message = undefined
    phase = 'working'
    let keyMaterial: ArrayBuffer | undefined
    try {
      keyMaterial = await readKeyMaterial(current.created)
    }
    catch (error) {
      message = passkeyNotice(error, m.error_passkey_cancelled())
      phase = 'confirm'
      return
    }
    if (gone) {
      discardPasskey(current.created)
      return
    }
    if (!keyMaterial)
      return storeUnsupported(current)
    await finish(current, keyMaterial)
  }

  async function add() {
    message = undefined
    added = false
    phase = 'working'

    let masterKey: Uint8Array<ArrayBuffer> | undefined
    try {
      masterKey = await readMasterKey(roomId, (await prepareEntry()).value)
    }
    catch (error) {
      return stop(error instanceof ApiError
        ? apiNotice(error)
        : passkeyNotice(error, m.error_passkey_cancelled()))
    }
    if (gone)
      masterKey?.fill(0)
    if (gone || !masterKey)
      return stop(m.enter_locked())

    let created: CreatedPasskey
    try {
      created = await createPasskey((await prepareAddition()).options, { roomId, userId })
    }
    catch (error) {
      masterKey.fill(0)
      if (error instanceof ApiError)
        return stop(apiNotice(error))
      return stop(passkeyFailure(error) === 'excluded'
        ? m.passkeys_exists()
        : passkeyNotice(error, m.error_passkey_cancelled()))
    }

    if (gone) {
      masterKey.fill(0)
      discardPasskey(created)
      return
    }
    pending = { masterKey, created }
    if (!created.prfEnabled)
      return storeUnsupported(pending)
    if (created.prf)
      return await finish(pending, created.prf)
    await confirm()
  }

  async function signOut(pass: PassSummary) {
    revoking = true
    try {
      if (pass.current) {
        await signOutHere()
        onSignedOut()
        return
      }
      passes = (await revokeOwnPass(pass.id)).passes
    }
    catch {
      message = m.error_generic()
    }
    revoking = false
  }

  onMount(async () => {
    try {
      passkeys = await fetchPasskeys()
      passes = (await fetchPasses()).passes
    }
    catch {
      message = m.error_generic()
    }
  })

  onDestroy(() => {
    gone = true
    pending?.masterKey.fill(0)
    if (pending && phase === 'confirm')
      discardPasskey(pending.created)
  })
</script>

<div class='screen' data-testid='settings' data-phase={phase}>
  <header>
    <button type='button' class='secondary' data-testid='settings-back' onclick={onBack}>{m.settings_back()}</button>
    <h1>{m.settings_title()}</h1>
  </header>

  <Profile {roomId} {userId} />

  {#if notifications}
    <Notifications current={notifications} onChange={onNotifications} />
  {/if}
  <HomeScreen reveal={showSteps} />

  <section>
    <h2>{m.passkeys_title()}</h2>
    {#if phase === 'confirm'}
      <p>{m.setup_confirm_body()}</p>
    {:else}
      <p>{m.passkeys_body()}</p>
    {/if}
    {#if passkeys}
      <p class='count' data-testid='passkey-count'>{m.passkeys_count({ count: passkeys.count, limit: passkeys.limit })}</p>
    {/if}
    {#if !available}
      <Notice>{m.error_passkeys_missing()}</Notice>
    {:else if message}
      <Notice>{message}</Notice>
    {:else if added}
      <p class='done' role='status' data-testid='passkey-added'>{m.passkeys_added()}</p>
    {:else if full && passkeys}
      <p data-testid='passkey-limit'>{m.passkeys_limit({ limit: passkeys.limit })}</p>
    {/if}
    {#if phase === 'confirm'}
      <button type='button' data-testid='confirm-passkey' onclick={confirm}>{m.setup_confirm_button()}</button>
    {:else}
      <button type='button' data-testid='add-passkey' disabled={phase !== 'ready' || !available || !passkeys || full} onclick={add}>{m.passkeys_add_button()}</button>
    {/if}
  </section>

  {#if passes}
    <section>
      <h2>{m.devices_title()}</h2>
      <p>{m.devices_body()}</p>
      <Devices {passes} busy={revoking} onRevoke={signOut} />
    </section>
  {/if}

  <Leave {roomId} {userId} {onLeft} />
  <Legal links={legal} />
</div>

<style>
  .screen,
  section {
    display: grid;
    gap: 1rem;
  }

  .screen {
    gap: 2rem;
  }

  header {
    display: grid;
    gap: 0.5rem;
    justify-items: start;
  }

  h1 {
    margin: 0;
    font-size: 1.5rem;
  }

  h2 {
    margin: 0;
    font-size: 1.125rem;
  }

  p {
    margin: 0;
    color: var(--color-text-muted);
  }

  .count,
  .done {
    color: var(--color-text);
  }

  .done {
    font-weight: 600;
  }
</style>
