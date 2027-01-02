<script lang='ts'>
  import { onDestroy, onMount } from 'svelte'
  import { MEMBER_NAME_MAX_LENGTH, normalizeMemberName } from '../../shared/api.ts'
  import { sealDisplayName, sealIcon } from '../crypto/profile.ts'
  import { loadMasterKey } from '../lib/keystore.ts'
  import { openNames } from '../lib/names.ts'
  import { fetchProfile, makeIcon, openPortrait, saveProfile } from '../lib/profile.ts'
  import { m } from '../paraglide/messages.js'
  import Avatar from './Avatar.svelte'
  import Notice from './Notice.svelte'

  const { roomId, userId }: {
    roomId: string
    userId: string
  } = $props()

  let key: CryptoKey | undefined
  let picker = $state<HTMLInputElement>()
  let ready = $state(false)
  let busy = $state(false)
  let name = $state('')
  let shown = $state<string>()
  let username = $state<string>()
  let picture = $state<string>()
  let message = $state<string>()
  let saved = $state(false)

  const binding = $derived({ roomId, userId })

  function show(image: Blob | undefined) {
    if (picture)
      URL.revokeObjectURL(picture)
    picture = image && URL.createObjectURL(image)
  }

  async function run(action: (roomKey: CryptoKey) => Promise<void>) {
    const roomKey = key
    if (!roomKey || busy)
      return
    busy = true
    message = undefined
    saved = false
    try {
      await action(roomKey)
      saved = true
    }
    catch (error) {
      message = error instanceof Error && error.name === 'ApiError'
        ? m.error_generic()
        : m.profile_picture_invalid()
    }
    busy = false
  }

  async function saveName(event: SubmitEvent) {
    event.preventDefault()
    const normalized = name.trim() === ''
      ? null
      : normalizeMemberName(name)
    if (normalized === undefined) {
      saved = false
      message = m.profile_name_invalid({ max: MEMBER_NAME_MAX_LENGTH })
      return
    }
    await run(async (roomKey) => {
      await saveProfile({
        displayName: normalized === null
          ? null
          : await sealDisplayName(roomKey, binding, normalized),
      })
      shown = normalized ?? undefined
      name = normalized ?? ''
    })
  }

  async function choose() {
    const file = picker?.files?.[0]
    if (picker)
      picker.value = ''
    if (!file)
      return
    await run(async (roomKey) => {
      const image = await makeIcon(file)
      await saveProfile({ icon: await sealIcon(roomKey, binding, image) })
      show(new Blob([image], { type: 'image/jpeg' }))
    })
  }

  async function removePicture() {
    await run(async () => {
      await saveProfile({ icon: null })
      show(undefined)
    })
  }

  async function openedPicture(roomKey: CryptoKey, icon: string): Promise<Blob | undefined> {
    try {
      return await openPortrait(roomKey, binding, icon)
    }
    catch {
      return undefined
    }
  }

  onMount(async () => {
    try {
      const roomKey = await loadMasterKey(roomId, userId)
      if (!roomKey)
        return
      const profile = await fetchProfile()
      const names = await openNames(roomKey, roomId, { userId, ...profile })
      username = names.username
      shown = names.displayName
      name = shown ?? ''
      show(profile.icon === null
        ? undefined
        : await openedPicture(roomKey, profile.icon))
      key = roomKey
      ready = true
    }
    catch {
      message = m.error_generic()
    }
  })

  onDestroy(() => show(undefined))
</script>

<section data-testid='profile'>
  <h2>{m.profile_title()}</h2>
  <p>{m.profile_body()}</p>

  <div class='picture'>
    <Avatar {userId} name={shown ?? username} src={picture} large />
    <div class='choices'>
      <input type='file' accept='image/*' hidden bind:this={picker} data-testid='picture-input' onchange={choose} />
      <button type='button' class='secondary' data-testid='choose-picture' disabled={!ready || busy} onclick={() => picker?.click()}>{m.profile_picture_choose()}</button>
      {#if picture}
        <button type='button' class='secondary' data-testid='remove-picture' disabled={!ready || busy} onclick={removePicture}>{m.profile_picture_remove()}</button>
      {/if}
    </div>
  </div>

  <form onsubmit={saveName}>
    <label>
      <span>{m.profile_name_label()}</span>
      <input spellcheck='false' writingsuggestions='false' type='text' bind:value={name} data-testid='display-name' autocomplete='nickname' disabled={!ready} />
    </label>
    <p class='hint'>{m.profile_name_hint()}</p>
    <button type='submit' class='secondary' data-testid='save-display-name' disabled={!ready || busy}>{m.profile_name_save()}</button>
  </form>

  {#if message}
    <Notice>{message}</Notice>
  {:else if saved}
    <p class='done' role='status' data-testid='profile-saved'>{m.profile_saved()}</p>
  {/if}
</section>

<style>
  section,
  form {
    display: grid;
    gap: 1rem;
  }

  form {
    justify-items: start;
  }

  h2 {
    margin: 0;
    font-size: 1.125rem;
  }

  p {
    margin: 0;
    color: var(--color-text-muted);
  }

  .picture {
    display: flex;
    gap: 1rem;
    align-items: center;
  }

  .choices {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
  }

  label {
    display: grid;
    gap: 0.375rem;
    width: 100%;
    font-weight: 600;
  }

  .hint {
    font-size: 0.875rem;
  }

  .done {
    color: var(--color-text);
    font-weight: 600;
  }
</style>
