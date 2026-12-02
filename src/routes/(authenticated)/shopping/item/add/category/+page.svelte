<script lang="ts">
  import { invalidateAll } from '$app/navigation';
  import { getApiClient } from '$lib/apiClient';
  import ApiForm from '$lib/components/ApiForm.svelte';
  import ApiFormItem from '$lib/components/ApiFormItem.svelte';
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

  // Always goes back to the add page, even if this page was opened from the typo page.
  const back = () => run(async () => {
    restorePendingItem(data.logged_in_user.id);
    await returnToAddPage();
  });

  const pickCategory = (categoryId: string) => run(async () => {
    const userId = data.logged_in_user.id;
    acceptPendingItem(userId, { amount: data.item.amount, name: data.item.name, categoryId });
    await finishResolving(userId, data.saveAfterResolve);
  });

  let categoryName = $state('');

  async function submitNewCategoryAction() {
    const client = getApiClient();
    return client.api.shopping.category.$post({
      json: { name: categoryName, id: null }
    });
  }

  async function onNewCategorySuccess() {
    await invalidateAll();
    categoryName = '';
  }
</script>

<svelte:head>
  <title>{ m.shopping_categorize() }</title>
</svelte:head>

<div class="action-bar">
  <button type="button" disabled={busy} onclick={back}>{ m.generic_back() }</button>
</div>

<article>
  <h2>{ m.shopping_categorize() }</h2>

  <p>{ m.shopping_categorize_item({ item: data.item.name }) }</p>
  <div class="action-row">
    {#each data.selectableCategories as category (category.id)}
      <button type="button" disabled={busy} onclick={() => pickCategory(category.id)}>
        {category.name}
      </button>
    {/each}
  </div>

  <ApiForm
    submitAction={submitNewCategoryAction}
    onSuccess={onNewCategorySuccess}
    submitButtonText={m.settings_categories_add()}
  >
    <ApiFormItem
      label={m.shopping_categorize_new_category()}
      name="name"
      bind:value={categoryName}
    />
  </ApiForm>
</article>
