<script lang="ts">
  import * as m from '$lib/paraglide/messages.js';
  import { addToast } from '$lib/stores/toast';
  import {
    acceptPendingItem,
    finishResolving,
    restorePendingItem,
    returnToAddPage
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

  const pickVariant = (name: string) => run(async () => {
    const userId = data.logged_in_user.id;
    acceptPendingItem(userId, { amount: data.item.amount, name });
    await finishResolving(userId, data.saveAfterResolve);
  });
</script>

<svelte:head>
  <title>{ m.shopping_pick_variant({ item: data.item.name }) }</title>
</svelte:head>

<article>
  <h2>{ m.shopping_pick_variant({ item: data.item.name }) }</h2>

  <div class="action-row">
    {#if data.item.selectable}
      <button type="button" disabled={busy} onclick={() => pickVariant(data.item.name)}>
        {data.item.name}
      </button>
    {/if}
    {#each data.item.variants as variant (variant.id)}
      <button type="button" disabled={busy} onclick={() => pickVariant(variant.name)}>
        {variant.name}
      </button>
    {/each}
  </div>
  <div class="action-row">
    <button type="button" class="secondary" disabled={busy} onclick={cancel}>{ m.generic_cancel() }</button>
  </div>
</article>
