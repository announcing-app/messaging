<script lang='ts'>
  import type { AuthOptionsResponse, RoomSession } from '../../shared/api.ts'
  import type { StoredImage } from '../../shared/images.ts'
  import type { Prepared } from '../lib/entry.ts'
  import type { Picture } from '../lib/images.ts'
  import type { Thumbnails } from '../lib/thumbnails.ts'
  import { onMount, untrack } from 'svelte'
  import { SvelteSet } from 'svelte/reactivity'
  import { openImageInfo } from '../crypto/image.ts'
  import { errorCode } from '../lib/api.ts'
  import { confirmPasskey, isFresh, prepareEntry } from '../lib/entry.ts'
  import { formatSize, imageLabel } from '../lib/format.ts'
  import { fetchImages } from '../lib/images.ts'
  import { loadMasterKey } from '../lib/keystore.ts'
  import { deleteMessages } from '../lib/messages.ts'
  import { passkeyNotice } from '../lib/notices.ts'
  import { m } from '../paraglide/messages.js'
  import Notice from './Notice.svelte'
  import Thumbnail from './Thumbnail.svelte'
  import Viewer from './Viewer.svelte'

  const { roomId, session, thumbnails, removed, arrivals, onBack }: {
    roomId: string
    session: RoomSession
    thumbnails: Thumbnails
    removed: SvelteSet<string>
    arrivals: number
    onBack: () => void
  } = $props()

  interface Item extends StoredImage {
    own: boolean
    picture: Picture | undefined
  }

  type Phase = 'browse' | 'select' | 'ask' | 'working' | 'passkey'

  const chosen = new SvelteSet<string>()
  let items = $state.raw<Item[]>()
  let more = $state(false)
  let loading = $state(false)
  let unavailable = $state(false)
  let phase = $state<Phase>('browse')
  let message = $state<string>()
  let viewed = $state.raw<{ picture: Picture, label: string }>()
  let entry: Prepared<AuthOptionsResponse> | undefined
  let queue = Promise.resolve()

  const shown = $derived(items?.filter(item => !removed.has(item.id)) ?? [])
  const selected = $derived(shown.filter(item => chosen.has(item.id)))
  const selectedSize = $derived(selected.reduce((total, item) => total + item.size, 0))

  async function reveal(images: StoredImage[]): Promise<Item[]> {
    const key = await loadMasterKey(roomId)
    return await Promise.all(images.map(async (image) => {
      let picture: Picture | undefined
      if (key) {
        try {
          const { image: info } = await openImageInfo(key, { roomId, sender: image.sender, id: image.id }, image.body)
          picture = { id: image.id, sender: image.sender, type: info.type }
        }
        catch {}
      }
      return { ...image, own: image.sender === session.userId, picture }
    }))
  }

  function load(older: boolean) {
    queue = queue.then(async () => {
      loading = true
      try {
        const current = items ?? []
        const page = await fetchImages(older
          ? current.at(-1)?.seq
          : undefined)
        const fresh = await reveal(page.images)
        const last = fresh.at(-1)?.seq ?? 0
        const rest = older || !page.more
          ? []
          : current.filter(item => item.seq < last)
        items = [
          ...older
            ? current
            : [],
          ...fresh,
          ...rest,
        ]
        unavailable = false
        if (older || rest.length === 0)
          more = page.more
      }
      catch {
        unavailable = true
      }
      loading = false
    })
  }

  function press(item: Item) {
    if (phase === 'browse') {
      if (item.picture) {
        viewed = {
          picture: item.picture,
          label: imageLabel(item.sentAt),
        }
      }
    }
    else if (!chosen.delete(item.id)) {
      chosen.add(item.id)
    }
  }

  function stop() {
    chosen.clear()
    message = undefined
    phase = 'browse'
  }

  async function remove() {
    message = undefined
    phase = 'working'
    const ids = selected.map(item => item.id)
    try {
      await deleteMessages(ids)
      for (const id of ids)
        removed.add(id)
      stop()
    }
    catch (error) {
      if (errorCode(error) !== 'auth_required') {
        message = m.error_generic()
        phase = 'ask'
        return
      }
      try {
        entry = await prepareEntry()
        phase = 'passkey'
      }
      catch {
        message = m.error_generic()
        phase = 'ask'
      }
    }
  }

  async function confirmAndRemove() {
    message = undefined
    phase = 'working'
    try {
      const current = isFresh(entry)
        ? entry
        : await prepareEntry()
      entry = undefined
      if (await confirmPasskey(roomId, current.value))
        return await remove()
      message = m.error_generic()
    }
    catch (error) {
      message = passkeyNotice(error, m.error_passkey_cancelled())
    }
    phase = 'passkey'
  }

  const known = untrack(() => arrivals)

  $effect(() => {
    if (arrivals !== known)
      untrack(() => load(false))
  })

  onMount(() => load(false))
</script>

<div class='screen' data-testid='images' data-phase={phase}>
  <header>
    <button type='button' class='secondary' data-testid='images-back' onclick={onBack}>{m.settings_back()}</button>
    <div class='title'>
      <h1>{m.images_title()}</h1>
      {#if phase === 'browse' && shown.length > 0}
        <button type='button' class='secondary' data-testid='select-images' onclick={() => phase = 'select'}>{m.images_select()}</button>
      {/if}
    </div>
  </header>

  {#if phase !== 'browse'}
    <p class='hint'>{session.admin
      ? m.images_select_hint_admin()
      : m.images_select_hint()}</p>
  {/if}

  {#if unavailable}
    <Notice>{m.error_generic()}</Notice>
  {/if}

  {#if !items && loading}
    <p data-testid='images-loading'>{m.loading()}</p>
  {:else if items && shown.length === 0 && !more}
    <p data-testid='images-empty'>{m.images_empty()}</p>
  {:else}
    <ul>
      {#each shown as item (item.id)}
        <li>
          <button
            type='button'
            class={[
              'cell',
              {
                chosen: chosen.has(item.id),
              },
            ]}
            aria-label={imageLabel(item.sentAt)}
            aria-pressed={phase === 'browse'
              ? undefined
              : chosen.has(item.id)}
            disabled={phase === 'browse'
              ? !item.picture
              : phase !== 'select' || (!item.own && !session.admin)}
            data-testid='image'
            data-own={item.own}
            onclick={() => press(item)}
          >
            {#if item.picture}
              <Thumbnail {thumbnails} picture={item.picture} />
            {/if}
          </button>
        </li>
      {/each}
    </ul>
    {#if more}
      <button type='button' class='secondary' data-testid='more-images' disabled={loading} onclick={() => load(true)}>{m.images_more()}</button>
    {/if}
  {/if}

  {#if phase !== 'browse'}
    <div class='bar' data-testid='selection'>
      <p data-testid='selection-size'>{m.images_selected({
        count: selected.length,
        size: formatSize(selectedSize),
      })}</p>
      {#if phase === 'ask'}
        <p>{m.images_delete_confirm({ count: selected.length })}</p>
      {:else if phase === 'passkey'}
        <p>{m.images_delete_passkey()}</p>
      {/if}
      {#if message}
        <Notice>{message}</Notice>
      {/if}
      <div class='choices'>
        {#if phase === 'passkey'}
          <button type='button' class='secondary' data-testid='delete-images-passkey' onclick={confirmAndRemove}>{m.enter_button()}</button>
        {:else if phase === 'select'}
          <button type='button' class='secondary danger' data-testid='delete-images' disabled={selected.length === 0} onclick={() => phase = 'ask'}>{m.chat_delete()}</button>
        {:else}
          <button type='button' class='secondary danger' data-testid='delete-images-yes' disabled={phase === 'working' || selected.length === 0} onclick={remove}>{m.chat_delete()}</button>
        {/if}
        <button type='button' class='secondary' data-testid='cancel-selection' disabled={phase === 'working'} onclick={stop}>{m.cancel()}</button>
      </div>
    </div>
  {/if}
</div>

{#if viewed && !removed.has(viewed.picture.id)}
  <Viewer {roomId} {thumbnails} picture={viewed.picture} label={viewed.label} onClose={() => viewed = undefined} />
{/if}

<style>
  .screen {
    display: flex;
    flex-direction: column;
    gap: 1rem;
    min-height: calc(100dvh - 3rem);
  }

  header {
    display: grid;
    gap: 0.5rem;
    justify-items: start;
  }

  .title {
    display: flex;
    gap: 1rem;
    align-items: center;
    justify-content: space-between;
    width: 100%;
    min-height: 2.75rem;
  }

  h1 {
    margin: 0;
    font-size: 1.5rem;
  }

  p {
    margin: 0;
    color: var(--color-text-muted);
  }

  .hint {
    font-size: 0.875rem;
  }

  ul {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(6.5rem, 1fr));
    gap: 0.25rem;
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .cell {
    position: relative;
    aspect-ratio: 1;
    min-height: 0;
    padding: 0;
    overflow: hidden;
    border: 0;
    border-radius: 0.25rem;
    background: var(--color-surface);
  }

  .cell[aria-pressed]::after {
    position: absolute;
    top: 0.375rem;
    right: 0.375rem;
    display: grid;
    place-items: center;
    width: 1.5rem;
    height: 1.5rem;
    border: 2px solid #ffffff;
    border-radius: 50%;
    background: rgb(0 0 0 / 35%);
    color: #ffffff;
    font-size: 0.875rem;
    line-height: 1;
    content: '';
  }

  .cell[aria-pressed]:disabled::after {
    content: none;
  }

  .cell.chosen::after {
    background: var(--color-fill);
    content: '✓';
  }

  .cell.chosen:disabled::after {
    content: '✓';
  }

  .bar {
    position: sticky;
    bottom: 0;
    display: grid;
    gap: 0.75rem;
    margin: auto -1.5rem -1.5rem;
    padding: 0.75rem 1.5rem;
    padding-bottom: max(0.75rem, env(safe-area-inset-bottom));
    border-top: 1px solid var(--color-border);
    background: var(--color-bg);
  }

  .choices {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
  }

  .danger {
    color: var(--color-danger);
  }
</style>
