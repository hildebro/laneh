<script lang="ts">
  import * as m from '$lib/paraglide/messages.js';
  import { addToast } from '$lib/stores/toast';
  import {
    acceptPendingItem,
    finishResolving,
    openResolvePage,
    resolveItemName,
    restorePendingItem,
    returnToAddPage,
    toPendingItem
  } from '$lib/utils/shoppingItemDraft';

  let { data } = $props();

  let busy = $state(false);

  async function run(action: () => Promise<void>) {
    busy = true;
    try {
      await action();
    } catch (error) {
      console.error(error);
      addToast({ message: m.form_error_generic(), type: 'error' });
    } finally {
      busy = false;
    }
  }

  const cancel = () => run(async () => {
    restorePendingItem(data.logged_in_user.id);
    await returnToAddPage();
  });

  // The typed name doesn't exist yet, so it needs a category. Cancelling there goes back to the add page, not here.
  const keepName = () => run(() => openResolvePage(
    data.logged_in_user.id,
    { amount: data.item.amount, name: data.item.name, resolution: 'unknown' },
    data.saveAfterResolve,
    true
  ));

  // The suggested item may be a base item, whose variant has to be picked next.
  const correctName = () => run(async () => {
    const userId = data.logged_in_user.id;
    const resolution = await resolveItemName(data.item.suggestion, false);
    const pendingItem = toPendingItem(data.item, resolution);

    if (pendingItem) {
      await openResolvePage(userId, pendingItem, data.saveAfterResolve, true);
    } else {
      acceptPendingItem(userId, { amount: data.item.amount, name: resolution.name });
      await finishResolving(userId, data.saveAfterResolve);
    }
  });
</script>

<svelte:head>
  <title>{ m.shopping_typo() }</title>
</svelte:head>

<article>
  <h2>{ m.shopping_typo() }</h2>

  <p>{ m.shopping_typo_question({ name: data.item.name, suggestion: data.item.suggestion }) }</p>
  {#if !data.item.keepAllowed}
    <p>{ m.shopping_typo_synonym({ name: data.item.name, suggestion: data.item.suggestion }) }</p>
  {/if}

  <div class="action-row">
    <button type="button" class="secondary" disabled={busy} onclick={cancel}>{ m.generic_cancel() }</button>
    {#if data.item.keepAllowed}
      <button type="button" class="secondary" disabled={busy} onclick={keepName}>
        { m.shopping_typo_keep({ name: data.item.name }) }
      </button>
    {/if}
    <button type="button" disabled={busy} onclick={correctName}>
      { m.shopping_typo_correct({ suggestion: data.item.suggestion }) }
    </button>
  </div>
</article>
