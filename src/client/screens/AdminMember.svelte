<script lang='ts'>
  import type { Member } from '../lib/admin.ts'
  import { untrack } from 'svelte'
  import { MEMBER_NAME_MAX_LENGTH, normalizeMemberName } from '../../shared/api.ts'
  import { formatDate } from '../lib/devices.ts'
  import { m } from '../paraglide/messages.js'
  import Devices from './Devices.svelte'
  import Notice from './Notice.svelte'

  const { member, self, busy, canInvite, onBack, onRename, onInvite, onRevokeInvite, onRole, onSuspend, onClear, onRevokePass }: {
    member: Member
    self: boolean
    busy: boolean
    canInvite: boolean
    onBack: () => void
    onRename: (name: string) => Promise<boolean>
    onInvite: () => void
    onRevokeInvite: () => void
    onRole: (admin: boolean) => void
    onSuspend: () => void
    onClear: () => void
    onRevokePass: (passId: number) => void
  } = $props()

  let name = $state(untrack(() => member.name ?? ''))
  let nameProblem = $state(false)
  let renamed = $state(false)
  let confirming = $state<'invite' | 'suspend'>()

  const shown = $derived(member.name ?? m.member_unnamed())

  async function rename(event: SubmitEvent) {
    event.preventDefault()
    renamed = false
    const normalized = normalizeMemberName(name)
    nameProblem = !normalized
    if (normalized)
      renamed = await onRename(normalized)
  }

  function inviteWarning(): string {
    if (member.status === 'active')
      return m.reinvite_active_warning({ name: shown })
    return member.status === 'suspended'
      ? m.reinvite_suspended_warning({ name: shown })
      : m.reinvite_pending_warning({ name: shown })
  }
</script>

<section data-testid='member-detail' data-status={member.status}>
  <button type='button' class='secondary' data-testid='member-back' onclick={onBack}>{m.member_back()}</button>
  <h2 data-testid='member-title'>{shown}</h2>

  <form onsubmit={rename}>
    <label>
      <span>{m.invite_name_label()}</span>
      <input spellcheck='false' writingsuggestions='false' type='text' bind:value={name} data-testid='rename-input' autocomplete='off' required />
    </label>
    {#if nameProblem}
      <Notice>{m.invite_name_invalid({ max: MEMBER_NAME_MAX_LENGTH })}</Notice>
    {/if}
    <button type='submit' class='secondary' data-testid='rename-save' disabled={busy}>{m.member_name_save()}</button>
    {#if renamed}
      <p class='done' role='status' data-testid='rename-saved'>{m.member_name_saved()}</p>
    {/if}
  </form>
</section>

{#if !self}
  <section>
    <h3>{m.member_invite_title()}</h3>
    {#if member.status === 'suspended'}
      <p data-testid='member-state'>{m.member_suspended_body()}</p>
    {:else if member.status === 'active'}
      <p data-testid='member-state'>{m.member_active_body()}</p>
    {:else if member.invite}
      <p data-testid='member-state'>{m.member_invite_open({
        date: formatDate(member.invite.expiresAt),
        failures: member.invite.failures,
      })}</p>
    {:else}
      <p data-testid='member-state'>{m.member_invite_closed_body()}</p>
    {/if}
    {#if confirming === 'invite'}
      <div class='confirm' data-testid='reinvite-confirm'>
        <p>{inviteWarning()}</p>
        {#if member.admin}
          <p data-testid='reinvite-admin'>{m.reinvite_admin_warning()}</p>
        {/if}
        <button type='button' data-testid='reinvite-yes' disabled={busy} onclick={onInvite}>{m.reinvite_confirm()}</button>
        <button type='button' class='secondary' data-testid='reinvite-no' onclick={() => confirming = undefined}>{m.cancel()}</button>
      </div>
    {:else}
      <button type='button' class='secondary' data-testid='reinvite' disabled={busy || !canInvite} onclick={() => confirming = 'invite'}>{m.member_reinvite()}</button>
      {#if member.invite}
        <button type='button' class='secondary' data-testid='revoke-invite' disabled={busy} onclick={onRevokeInvite}>{m.member_invite_revoke()}</button>
      {/if}
    {/if}
  </section>
{/if}

{#if member.status === 'active' || member.admin}
  <section>
    <h3>{m.member_role_title()}</h3>
    <p>{m.member_role_body()}</p>
    {#if member.admin}
      <button type='button' class='secondary' data-testid='remove-admin' disabled={busy} onclick={() => onRole(false)}>{m.member_role_remove()}</button>
    {:else}
      <button type='button' class='secondary' data-testid='make-admin' disabled={busy} onclick={() => onRole(true)}>{m.member_role_grant()}</button>
    {/if}
  </section>
{/if}

{#if member.status === 'active'}
  <section>
    <h3>{m.devices_title()}</h3>
    <Devices passes={member.passes} {busy} onRevoke={pass => onRevokePass(pass.id)} />
  </section>
{/if}

{#if !self && (member.displayName !== undefined || member.icon)}
  <section>
    <h3>{m.member_profile_title()}</h3>
    <p>{m.member_profile_body()}</p>
    <button type='button' class='secondary' data-testid='clear-profile' disabled={busy} onclick={onClear}>{m.member_profile_clear()}</button>
  </section>
{/if}

{#if !self && member.status !== 'suspended'}
  <section>
    <h3>{m.member_suspend_title()}</h3>
    {#if confirming === 'suspend'}
      <div class='confirm' data-testid='suspend-confirm'>
        <p>{m.member_suspend_warning({ name: shown })}</p>
        <button type='button' data-testid='suspend-yes' disabled={busy} onclick={onSuspend}>{m.member_suspend_confirm()}</button>
        <button type='button' class='secondary' data-testid='suspend-no' onclick={() => confirming = undefined}>{m.cancel()}</button>
      </div>
    {:else}
      <p>{m.member_suspend_body()}</p>
      <button type='button' class='secondary' data-testid='suspend' disabled={busy} onclick={() => confirming = 'suspend'}>{m.member_suspend_button()}</button>
    {/if}
  </section>
{/if}

<style>
  section,
  form {
    display: grid;
    gap: 1rem;
    justify-items: start;
  }

  form,
  label,
  .confirm {
    width: 100%;
  }

  h2 {
    margin: 0;
    font-size: 1.25rem;
    overflow-wrap: anywhere;
  }

  h3 {
    margin: 0;
    font-size: 1.0625rem;
  }

  p {
    margin: 0;
    color: var(--color-text-muted);
  }

  label {
    display: grid;
    gap: 0.375rem;
    font-weight: 600;
  }

  .done {
    color: var(--color-text);
    font-weight: 600;
  }

  .confirm {
    display: grid;
    gap: 0.75rem;
    justify-items: start;
  }
</style>
