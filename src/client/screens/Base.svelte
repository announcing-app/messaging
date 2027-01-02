<script lang='ts'>
  import type { ApiErrorCode, CreateRoomRequest, CreateRoomResponse, CreationTerms, LegalLinks } from '../../shared/api.ts'
  import type { RoomLocation } from '../../shared/location.ts'
  import type { Challenge } from '../lib/turnstile.ts'
  import { untrack } from 'svelte'
  import { normalizeRoomName, ROOM_NAME_MAX_LENGTH } from '../../shared/api.ts'
  import { randomToken } from '../../shared/base64url.ts'
  import { LOCATIONS } from '../../shared/location.ts'
  import { errorCode, postUntilAnswered } from '../lib/api.ts'
  import { findRoom } from '../lib/entry.ts'
  import { passkeyNotice } from '../lib/notices.ts'
  import { passkeysAvailable } from '../lib/passkey.ts'
  import { showChallenge } from '../lib/turnstile.ts'
  import { m } from '../paraglide/messages.js'
  import { fetchSite, roomUrl } from '../site.ts'
  import Legal from './Legal.svelte'
  import Notice from './Notice.svelte'

  const props: { location: RoomLocation, terms: CreationTerms, legal: LegalLinks } = $props()

  const CODE_PREFIX = '#code='

  function codeInLink(): string | undefined {
    return location.hash.startsWith(CODE_PREFIX)
      ? location.hash.slice(CODE_PREFIX.length)
      : undefined
  }

  const REFUSALS: Partial<Record<ApiErrorCode, () => string>> = {
    code_required: m.base_create_code_note,
    code_invalid: m.base_create_code_invalid,
    challenge_failed: m.base_create_challenge_failed,
    address_limit: m.base_create_address_limit,
    day_limit: m.base_create_day_limit,
  }

  const LOCATION_NAMES: Record<RoomLocation, () => string> = {
    apac: m.location_apac,
    oc: m.location_oc,
    wnam: m.location_wnam,
    enam: m.location_enam,
    sam: m.location_sam,
    weur: m.location_weur,
    eeur: m.location_eeur,
    me: m.location_me,
    afr: m.location_afr,
  }

  const available = passkeysAvailable()
  let name = $state('')
  let region = $state(untrack(() => props.location))
  let busy = $state(false)
  let openMessage = $state<string>()
  let createMessage = $state<string>()
  let terms = $state.raw(untrack(() => props.terms))
  let code = $state(codeInLink() ?? '')
  let challengeBox = $state<HTMLElement>()
  let challengeMissing = $state(false)
  let token = $state<string>()
  let challenge: Challenge | undefined
  let setupToken = randomToken()
  const validName = $derived(normalizeRoomName(name))
  const givenCode = $derived(code.trim())
  const siteKey = $derived(terms.code || givenCode
    ? null
    : terms.challenge)
  const admitted = $derived(terms.code
    ? givenCode !== ''
    : siteKey === null || token !== undefined)

  $effect(() => {
    const box = challengeBox
    const key = siteKey
    if (!box || !key)
      return
    let gone = false
    showChallenge(box, key, value => token = value).then((shown) => {
      if (gone)
        shown.remove()
      else
        challenge = shown
    }).catch((error: unknown) => {
      console.error(error)
      challengeMissing = true
    })
    return () => {
      gone = true
      challenge?.remove()
      challenge = undefined
      token = undefined
    }
  })

  async function open() {
    openMessage = undefined
    busy = true
    try {
      const room = await findRoom()
      if (room.kind === 'found') {
        location.assign(roomUrl(room.label))
        return
      }
      openMessage = room.kind === 'deleted'
        ? m.base_open_deleted()
        : m.base_open_failed()
    }
    catch (error) {
      openMessage = passkeyNotice(error, m.base_open_failed())
    }
    busy = false
  }

  async function create(event: SubmitEvent) {
    event.preventDefault()
    if (!validName || !admitted)
      return
    createMessage = undefined
    busy = true
    try {
      const body: CreateRoomRequest = {
        name: validName,
        location: region,
        setupToken,
        code: givenCode || undefined,
        challenge: token,
      }
      const { roomId } = await postUntilAnswered<CreateRoomResponse>('/api/rooms', body)
      const address = `${roomUrl(roomId)}#setup=${setupToken}`
      setupToken = randomToken()
      location.assign(address)
    }
    catch (error) {
      const refusal = errorCode(error)
      createMessage = (refusal && REFUSALS[refusal]?.()) ?? m.base_create_failed()
      if (refusal === 'code_invalid' && !terms.code)
        code = ''
      if (refusal === 'code_required' || refusal === 'challenge_failed')
        await refreshTerms()
      challenge?.reset()
      busy = false
    }
  }

  async function refreshTerms() {
    try {
      const site = await fetchSite()
      if (site.kind === 'base')
        terms = site.creation
    }
    catch {}
  }

  function restored(event: PageTransitionEvent) {
    if (event.persisted)
      busy = false
  }
</script>

<svelte:window onpageshow={restored} onhashchange={() => code = codeInLink() ?? code} />

<div class='screen' data-testid='base'>
  <header>
    <h1>{m.app_name()}</h1>
    <p>{m.base_tagline()}</p>
  </header>

  {#if !available}
    <Notice>{m.error_passkeys_missing()}</Notice>
  {/if}

  <section>
    <h2>{m.base_open_title()}</h2>
    <p>{m.base_open_body()}</p>
    {#if openMessage}
      <Notice>{openMessage}</Notice>
    {/if}
    <button type='button' data-testid='open-room' disabled={busy || !available} onclick={open}>{m.base_open_button()}</button>
  </section>

  <section>
    <h2>{m.base_create_title()}</h2>
    <form onsubmit={create}>
      <label for='room-name'>{m.base_create_name()}</label>
      <input spellcheck='false' writingsuggestions='false'
             id='room-name'
             type='text'
             autocomplete='off'
             enterkeyhint='done'
             maxlength={ROOM_NAME_MAX_LENGTH}
             bind:value={name}
      />
      <p class='note'>{m.base_create_note()}</p>
      <label for='room-location'>{m.base_create_location()}</label>
      <select id='room-location' data-testid='room-location' bind:value={region}>
        {#each LOCATIONS as option (option)}
          <option value={option}>{LOCATION_NAMES[option]()}</option>
        {/each}
      </select>
      <p class='note'>{m.base_create_location_note()}</p>
      {#if terms.code}
        <label for='creation-code'>{m.base_create_code()}</label>
        <input
          id='creation-code'
          type='text'
          autocomplete='off'
          autocapitalize='off'
          autocorrect='off'
          spellcheck='false'
          writingsuggestions='false'
          data-testid='creation-code'
          bind:value={code}
        />
        <p class='note'>{m.base_create_code_note()}</p>
      {/if}
      {#if siteKey}
        <div class='challenge' data-testid='challenge' bind:this={challengeBox}></div>
      {/if}
      {#if siteKey && challengeMissing}
        <Notice>{m.base_create_challenge_missing()}</Notice>
      {:else if createMessage}
        <Notice>{createMessage}</Notice>
      {/if}
      {#if props.legal.terms}
        <p class='note' data-testid='accept-terms'>{m.legal_accept_create()}</p>
      {/if}
      <button type='submit' data-testid='create-room' disabled={busy || !available || !validName || !admitted}>{m.base_create_button()}</button>
    </form>
  </section>

  <Legal links={props.legal} />
</div>

<style>
  .screen,
  section,
  form {
    display: grid;
    gap: 0.75rem;
  }

  .screen {
    gap: 2.5rem;
  }

  header {
    text-align: center;
  }

  h1 {
    margin: 0 0 0.25rem;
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

  label {
    font-weight: 600;
  }

  .note {
    font-size: 0.875rem;
  }
</style>
