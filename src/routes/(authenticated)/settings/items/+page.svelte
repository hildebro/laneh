<script lang="ts">
  import { Undo2 } from '@lucide/svelte';
  import { onMount } from 'svelte';
  import { pushState, refreshAll, replaceState } from '$app/navigation';
  import { resolve } from '$app/paths';
  import { page } from '$app/state';
  import { getApiClient } from '$lib/apiClient';
  import type { ShoppingItem } from '$lib/backend/db/schema';
  import ItemBulkForm from '$lib/ItemBulkForm.svelte';
  import type { ItemEditorState } from '$lib/itemEditor';
  import ItemForm from '$lib/ItemForm.svelte';
  import ItemMerge from '$lib/ItemMerge.svelte';
  import ItemTable from '$lib/ItemTable.svelte';
  import * as m from '$lib/paraglide/messages.js';
  import { getLocale } from '$lib/paraglide/runtime.js';

  let { data } = $props();

  let items = $derived(data.categories.flatMap(category => category.shoppingItems));
  let itemsById = $derived(new Map(items.map(item => [item.id, item])));
  const existing = (itemIds: string[]) => itemIds.map(id => itemsById.get(id)).filter(item => !!item);

  let selected = $state<string[]>([]);
  // Merged or deleted items drop out of the selection.
  let selectedItems = $derived(existing(selected));

  // Only counted for the hint, so they are loaded after the page: finding them takes a while. Items that are gone since
  // drop out of their group.
  let candidateGroups = $state<ShoppingItem[][]>([]);
  let duplicateCount = $derived(candidateGroups
    .filter(group => existing(group.map(item => item.id)).length >= 2)
    .length);

  onMount(async () => {
    const response = await getApiClient().api.shopping.mergeCandidates.$get({ query: { locale: getLocale() } });
    if (response.ok) {
      candidateGroups = await response.json();
    }
  });

  // The editor lives in the page state, so going back closes it.
  let editor = $derived(page.state.itemEditor);
  let dialog = $state<HTMLDialogElement>();

  function open(state: ItemEditorState) {
    if (page.state.itemEditor) {
      replaceState('', { itemEditor: state });
    } else {
      pushState('', { itemEditor: state });
    }
  }

  function close() {
    if (page.state.itemEditor) {
      history.back();
    }
  }

  // The header is sticky too and its height depends on the device (safe area), so the toolbar sticks right below it.
  let headerHeight = $state(0);

  onMount(() => {
    const header = document.querySelector('header');
    if (!header) {
      return;
    }
    const observer = new ResizeObserver(() => headerHeight = header.offsetHeight);
    observer.observe(header);

    return () => observer.disconnect();
  });

  $effect(() => {
    if (editor && !dialog?.open) {
      dialog?.showModal();
    } else if (!editor && dialog?.open) {
      dialog.close();
    }
  });

  const openItem = (item: ShoppingItem) => open({ mode: 'edit', itemIds: [item.id] });

  // Reloads with refreshAll(), since invalidateAll() would reset the page state and close the editor without leaving
  // its history entry. Reloads before closing, since going back while the reload runs drops its result. The page itself
  // stays, so the search and filters are kept.
  async function reloadAndClose() {
    await refreshAll();
    close();
  }

  async function onSingleSaved(state: ItemEditorState) {
    // A variant added from its base item leads back to the base item.
    if (state.mode === 'add' && state.parentId && itemsById.has(state.parentId)) {
      open({ mode: 'edit', itemIds: [state.parentId] });
      await refreshAll();
    } else {
      await reloadAndClose();
    }
  }

  async function onBulkSaved() {
    selected = [];
    await reloadAndClose();
  }
</script>

<!-- Sticks below the header while items are selected, so the selection can be edited from anywhere in the list. -->
<div class="action-bar toolbar" class:selecting={selectedItems.length > 0} style:top="{headerHeight}px">
  {#if selectedItems.length > 0}
    <span class="selection-count">{m.settings_items_selected({ count: selectedItems.length })}</span>
    <button type="button" onclick={() => open({ mode: 'edit', itemIds: selectedItems.map(item => item.id) })}>
      {m.generic_edit()}
    </button>
    <button type="button" class="secondary" onclick={() => selected = []}>{m.settings_items_clear_selection()}</button>
  {:else}
    <button type="button" onclick={() => open({ mode: 'add', parentId: null })}>{m.settings_items_add()}</button>
  {/if}
</div>

{#if duplicateCount > 0}
  <article class="duplicates">
    <span>{m.settings_items_duplicates({ count: duplicateCount })}</span>
    <a role="button" class="secondary" href={resolve('/settings/items/merge')}>{m.settings_items_review()}</a>
  </article>
{/if}

<ItemTable categories={data.categories} bind:selected onOpen={openItem} />

<dialog class="sheet" bind:this={dialog} onclose={close}>
  {#if editor}
    <!-- Starts over whenever the panel shows something else, e.g. a variant opened from its base item. -->
    {#key JSON.stringify(editor)}
      {#if editor.mode === 'add'}
        {@const state = editor}
        <ItemForm
          item={null}
          initialParentId={state.parentId}
          {items}
          categories={data.categories}
          onSaved={() => onSingleSaved(state)}
          onCancel={close}
          onOpenItem={openItem}
          onAddVariant={(parent) => open({ mode: 'add', parentId: parent.id })}
        />
      {:else if editor.mode === 'edit'}
        {@const editedItems = existing(editor.itemIds)}
        {#if editedItems.length === 1}
          <ItemForm
            item={editedItems[0]}
            {items}
            categories={data.categories}
            onSaved={reloadAndClose}
            onCancel={close}
            onOpenItem={openItem}
            onAddVariant={(parent) => open({ mode: 'add', parentId: parent.id })}
          />
        {:else if editedItems.length > 1}
          <ItemBulkForm
            selectedItems={editedItems}
            {items}
            categories={data.categories}
            onSaved={onBulkSaved}
            onCancel={close}
            onMerge={() => open({ mode: 'merge', itemIds: editedItems.map(item => item.id) })}
          />
        {/if}
      {:else if editor.mode === 'merge'}
        {@const mergeItems = existing(editor.itemIds)}
        {#if mergeItems.length >= 2}
          <h2>{m.settings_items_merge()}</h2>
          <ItemMerge
            items={mergeItems}
            categories={data.categories}
            invalidateOnMerged={false}
            onMerged={onBulkSaved}
          >
            {#snippet additionalButtons()}
              <button type="button" onclick={() => open({ mode: 'edit', itemIds: mergeItems.map(item => item.id) })}>
                <Undo2 />
                {m.generic_cancel()}
              </button>
            {/snippet}
          </ItemMerge>
        {/if}
      {/if}
    {/key}
  {/if}
</dialog>

<style>
    .duplicates {
        width: 100%;
        max-width: var(--max-width);
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 0.75rem;
    }

    .toolbar.selecting {
        position: sticky;
        z-index: 50;
        padding: 0.5rem 0.75rem;

        background-color: var(--bg-surface);
        border: var(--default-border-width) solid var(--border-main);
        border-radius: var(--radius-container);
        box-shadow: var(--dialog-shadow);
    }

    .selection-count {
        margin-right: auto;
    }
</style>
