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

  let {
    // Null adds a new item.
    item,
    // Preselected base item for a new variant.
    initialParentId = null,
    items,
    categories,
    // Called after saving or deleting, without reloading the data: the caller does that before closing the editor.
    onSaved,
    onCancel,
    onOpenItem,
    onAddVariant
  }: {
    item: ShoppingItem | null,
    initialParentId?: string | null,
    items: ShoppingItem[],
    categories: ShoppingCategory[],
    onSaved: () => void | Promise<void>,
    onCancel: () => void,
    onOpenItem: (item: ShoppingItem) => void,
    onAddVariant: (parent: ShoppingItem) => void
  } = $props();

  // Taken once, so reloaded data doesn't overwrite what is being typed.
  let name = $state(untrack(() => item?.name ?? ''));
  let synonyms = $state(untrack(() => item?.synonyms.join(', ') ?? ''));
  let categoryId = $state(untrack(() => item?.categoryId ?? ''));
  let parentId = $state(untrack(() => item?.parentId ?? initialParentId ?? ''));
  let selectable = $state(untrack(() => item?.selectable ?? true));

  const byName = (a: ShoppingItem, b: ShoppingItem) => a.name.localeCompare(b.name);

  let variants = $derived(item ? items.filter(other => other.parentId === item.id).toSorted(byName) : []);

  // Variants are only one level deep, so an item can either be a variant or have variants.
  let canHaveParent = $derived(variants.length === 0);
  let canHaveVariants = $derived(!!item && !item.parentId);
  let parentCandidates = $derived(items.filter(other => !other.parentId && other.id !== item?.id).toSorted(byName));

  async function saveItem() {
    const client = getApiClient();
    const parent = canHaveParent && parentId ? parentId : null;

    return client.api.shopping.item.$post({
      json: {
        id: item?.id ?? null,
        name,
        // Variants always go into the category of their base item.
        categoryId: parent ? null : categoryId || null,
        synonyms: synonyms.split(','),
        parentId: parent,
        selectable
      }
    });
  }

  async function takeOffList() {
    const response = await getApiClient().api.shopping.deactivateItems.$post({ json: { itemIds: [item!.id] } });
    if (!response.ok) {
      addToast({ message: m.form_error_generic(), type: 'error' });

      return;
    }
    addToast({ message: m.form_success() });
    // Keeps the page state, so the editor stays open.
    await refreshAll();
  }

  let confirmingDelete = $state(false);

  async function deleteItem() {
    return getApiClient().api.shopping.deleteItems.$post({ json: { itemIds: [item!.id] } });
  }
</script>

<h2>{item ? m.settings_items_edit() : m.settings_items_add()}</h2>

{#if confirmingDelete}
  <ApiForm
    submitAction={deleteItem}
    onSuccess={onSaved}
    submitButtonText={m.generic_confirm()}
    submitButtonClasses="error"
    warnOnUnsavedChanges={false}
    invalidateOnSuccess={false}
  >
    <p>{m.settings_items_delete_single_info()}</p>
    {#snippet additionalButtons()}
      <button type="button" onclick={() => confirmingDelete = false}>
        <Undo2 />
        {m.generic_cancel()}
      </button>
    {/snippet}
  </ApiForm>
{:else}
  <div class="editor">
    <ApiForm submitAction={saveItem} onSuccess={onSaved} warnOnUnsavedChanges={false} invalidateOnSuccess={false}>
      <ApiFormItem label={m.generic_name()} name="name" bind:value={name} />
      <ApiFormItem label={m.settings_items_synonyms()} name="synonyms" bind:value={synonyms} />
      <p class="info">{m.settings_items_synonyms_info()}</p>
      {#if canHaveParent}
        <ApiFormItem label={m.settings_items_parent()} name="parentId" type="select" bind:value={parentId}>
          <option value="">{m.settings_items_no_parent()}</option>
          {#each parentCandidates as candidate (candidate.id)}
            <option value={candidate.id}>{candidate.name}</option>
          {/each}
        </ApiFormItem>
        <p class="info">{m.settings_items_parent_info()}</p>
      {/if}
      {#if !canHaveParent || !parentId}
        <ApiFormItem label={m.generic_category()} name="categoryId" type="select" bind:value={categoryId}>
          {#if !item}
            <option value="" selected></option>
          {/if}
          {#each categories as category (category.id)}
            <option value={category.id}>{category.name}</option>
          {/each}
        </ApiFormItem>
        {#if variants.length > 0}
          <p class="info">{m.settings_items_category_info()}</p>
        {/if}
      {/if}
      {#if variants.length > 0}
        <ApiFormItem label={m.settings_items_selectable()} name="selectable" type="checkbox" bind:value={selectable} />
        <p class="info">{m.settings_items_selectable_info()}</p>
      {/if}

      {#if item && canHaveVariants}
        <section>
          <h3>{m.settings_items_variants()}</h3>
          <div class="action-row">
            {#each variants as variant (variant.id)}
              <button type="button" class="tertiary" onclick={() => onOpenItem(variant)}>{variant.name}</button>
            {/each}
            <button type="button" class="secondary" onclick={() => onAddVariant(item)}>
              {m.settings_items_add_variant()}
            </button>
          </div>
        </section>
      {/if}

      <!-- All actions share one row at the bottom, the form's own save button comes last. -->
      {#snippet additionalButtons()}
        <span class="divider"></span>
        {#if item?.active}
          <button type="button" class="warning" onclick={takeOffList}>{m.settings_items_take_off_list()}</button>
        {/if}
        {#if item}
          <button type="button" class="error" onclick={() => confirmingDelete = true}>{m.settings_items_delete()}</button>
        {/if}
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
    .info {
        margin-top: 0;
        font-size: 0.9rem;
        color: var(--text-muted);
    }

    section {
        margin-top: 1rem;
    }

    h3 {
        margin-top: 0;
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
