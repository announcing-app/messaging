<script lang='ts'>
  import type { RoomSession } from '../../shared/api.ts'
  import { m } from '../paraglide/messages.js'

  const { session }: { session: RoomSession } = $props()
</script>

<div class='screen' data-testid='home'>
  <h1 data-testid='room-name'>{session.roomName}</h1>
  <p>{m.home_body()}</p>
  {#if session.admin}
    <p data-testid='admin'>{m.home_admin()}</p>
  {/if}
</div>

<style>
  .screen {
    display: grid;
    gap: 0.75rem;
    text-align: center;
  }

  h1 {
    margin: 0;
    font-size: 1.5rem;
    overflow-wrap: anywhere;
  }

  p {
    margin: 0;
    color: var(--color-text-muted);
  }
</style>
