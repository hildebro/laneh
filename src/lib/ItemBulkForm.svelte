<script lang="ts">
  import { Undo2 } from '@lucide/svelte';
  import { untrack } from 'svelte';
  import { refreshAll } from '$app/navigation';
  import { getApiClient } from '$lib/apiClient';
  import type { ShoppingCategory, ShoppingItem } from '$lib/backend/db/schema';
  import ApiForm from '$lib/components/ApiForm.svelte';
  import ApiFormItem from '$lib/components/ApiFormItem.svelte';
  import * as m from '$lib/paraglide/messages.js';
  import { addToast } from '$lib/stores/toast';

  // onSaved is called after saving or deleting, without reloading the data: the caller does that before closing the
  // editor.
  let {
    selectedItems,
    items,
    categories,
    onSaved,
    onCancel,
    onMerge
  }: {
    selectedItems: ShoppingItem[],
    items: ShoppingItem[],
    categories: ShoppingCategory[],
    onSaved: () => void | Promise<void>,
    onCancel: () => void,
    onMerge: () => void
  } = $props();

  // Shown while the selected items differ in a field. Fields that keep it aren't sent, so they stay as they are.
  const MIXED = '__mixed__';

  const commonValue = (values: string[]) => values.every(value => value === values[0]) ? values[0] : MIXED;

  let itemIds = $derived(selectedItems.map(item => item.id));

  // Taken once, so reloaded data doesn't overwrite what has been picked.
  const initialCategoryId = untrack(() => commonValue(selectedItems.map(item => item.categoryId ?? '')));
  const initialParentId = untrack(() => commonValue(selectedItems.map(item => item.parentId ?? '')));
  let categoryId = $state(initialCategoryId);
  let parentId = $state(initialParentId);

  let categoryChanged = $derived(categoryId !== MIXED && categoryId !== initialCategoryId);
  let parentChanged = $derived(parentId !== MIXED && parentId !== initialParentId);

  // Variants always follow their base item, so the category only matters for items that don't become variants.
  let becomesVariants = $derived(parentId !== MIXED && parentId !== '');

  // Variants are only one level deep, so only items that aren't variants themselves can become a parent.
  let parentCandidates = $derived(items
    .filter(item => !item.parentId && !itemIds.includes(item.id))
    .toSorted((a, b) => a.name.localeCompare(b.name)));

  let activeItemIds = $derived(selectedItems.filter(item => item.active).map(item => item.id));

  async function save() {
    return getApiClient().api.shopping.updateItems.$post({
      json: {
        itemIds,
        ...(parentChanged ? { parentId: parentId || null } : {}),
        ...(categoryChanged && !becomesVariants ? { categoryId } : {})
      }
    });
  }

  async function takeOffList() {
    const response = await getApiClient().api.shopping.deactivateItems.$post({ json: { itemIds: activeItemIds } });
    if (!response.ok) {
      addToast({ message: m.form_error_generic(), type: 'error' });

      return;
    }
    addToast({ message: m.form_success() });
    // Keeps the page state, so the editor stays open.
    await refreshAll();
  }

  let confirmingDelete = $state(false);

  async function deleteItems() {
    return getApiClient().api.shopping.deleteItems.$post({ json: { itemIds } });
  }
</script>

<h2>{m.settings_items_edit_selected({ count: selectedItems.length })}</h2>
<p class="selection">{selectedItems.map(item => item.name).join(', ')}</p>

{#if confirmingDelete}
  <ApiForm
    submitAction={deleteItems}
    onSuccess={onSaved}
    submitButtonText={m.generic_confirm()}
    submitButtonClasses="error"
    warnOnUnsavedChanges={false}
    invalidateOnSuccess={false}
  >
    <p>{m.settings_items_delete_info()}</p>
    {#snippet additionalButtons()}
      <button type="button" onclick={() => confirmingDelete = false}>
        <Undo2 />
        {m.generic_cancel()}
      </button>
    {/snippet}
  </ApiForm>
{:else}
  <div class="editor">
    <ApiForm submitAction={save} onSuccess={onSaved} warnOnUnsavedChanges={false} invalidateOnSuccess={false}>
      <ApiFormItem label={m.settings_items_parent()} name="parentId" type="select" bind:value={parentId}>
        {#if initialParentId === MIXED}
          <option value={MIXED}>{m.settings_items_mixed()}</option>
        {/if}
        <option value="">{m.settings_items_no_parent()}</option>
        {#each parentCandidates as candidate (candidate.id)}
          <option value={candidate.id}>{candidate.name}</option>
        {/each}
      </ApiFormItem>
      <p class="info">{m.settings_items_parent_info()}</p>
      {#if !becomesVariants}
        <ApiFormItem label={m.generic_category()} name="categoryId" type="select" bind:value={categoryId}>
          {#if initialCategoryId === MIXED}
            <option value={MIXED}>{m.settings_items_mixed()}</option>
          {/if}
          {#each categories as category (category.id)}
            <option value={category.id}>{category.name}</option>
          {/each}
        </ApiFormItem>
        <p class="info">{m.settings_items_category_info()}</p>
      {/if}

      <!-- All actions share one row at the bottom, the form's own save button comes last. -->
      {#snippet additionalButtons()}
        <span class="divider"></span>
        <button type="button" onclick={onMerge} disabled={selectedItems.length < 2}>{m.settings_items_merge()}</button>
        {#if activeItemIds.length > 0}
          <button type="button" class="warning" onclick={takeOffList}>{m.settings_items_take_off_list()}</button>
        {/if}
        <button type="button" class="error" onclick={() => confirmingDelete = true}>{m.settings_items_delete()}</button>
        <span class="spacer"></span>
        <button type="button" onclick={onCancel}>
          <Undo2 />
          {m.generic_cancel()}
        </button>
      {/snippet}
    </ApiForm>
  </div>
{/if}

<style>
    .selection {
        margin-top: 0;
        color: var(--text-muted);
    }

    .info {
        margin-top: 0;
        font-size: 0.9rem;
        color: var(--text-muted);
    }

    /* Fields take full rows, the buttons at the end share one. */
    .editor :global(form) {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 0.5rem;
    }

    .editor :global(form > :not(button)) {
        flex: 1 1 100%;
    }

    .editor .divider {
        margin-top: 1rem;
        border-top: var(--default-border-width) solid var(--border-main);
    }

    .editor .spacer {
        flex: 1 1 auto;
    }
</style>
