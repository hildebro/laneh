<script lang="ts">
  import { Undo2 } from '@lucide/svelte';
  import { resolve } from '$app/paths';
  import { getApiClient } from '$lib/apiClient';
  import ApiForm from '$lib/components/ApiForm.svelte';
  import ApiFormItem from '$lib/components/ApiFormItem.svelte';
  import * as m from '$lib/paraglide/messages.js';

  let { data } = $props();

  let id = $derived(data.item?.id);
  let name = $derived(data.item?.name || '');
  let synonyms = $derived(data.item?.synonyms.join(', ') ?? '');
  let categoryId = $state('');
  let parentId = $derived(data.item?.parentId ?? data.parent?.id ?? '');
  let selectable = $derived(data.item?.selectable ?? true);

  let variants = $derived(data.item?.children ?? []);

  // Variants are only one level deep, so an item can either be a variant or have variants.
  let canHaveParent = $derived(variants.length === 0);
  let canHaveVariants = $derived(!!data.item && !data.item.parentId);

  async function saveItem() {
    const client = getApiClient();
    return client.api.shopping.item.$post({
      json: {
        id: id ?? null,
        name,
        // Variants always go into the category of their base item.
        categoryId: id || parentId ? null : categoryId,
        synonyms: synonyms.split(','),
        parentId: canHaveParent && parentId ? parentId : null,
        selectable
      }
    });
  }

  // A variant added from its base item leads back to the base item.
  let savedUrl = $derived(data.parent
    ? resolve('/(authenticated)/settings/items/[item]', { item: data.parent.id })
    : resolve('/settings/items'));

  async function deleteItem() {
    const client = getApiClient();
    return client.api.shopping.deleteItems.$post({ json: { itemIds: [id as string] } });
  }

  let deleteDialog = $state<HTMLDialogElement>();
</script>

<article>
  <h2>
    {#if data.item}
      { m.settings_items_edit() }
    {:else}
      { m.settings_items_add() }
    {/if}
  </h2>
  <ApiForm submitAction={saveItem} onSuccess={savedUrl}>
    <ApiFormItem
      label={m.generic_name()}
      name="name"
      bind:value={name}
    />
    {#if !data.item && !parentId}
      <ApiFormItem
        label={m.generic_category()}
        name="categoryId"
        type="select"
        bind:value={categoryId}
      >
        <option value="" selected></option>
        {#each data.categories as category (category.id)}
          <option value={category.id}>{category.name}</option>
        {/each}
      </ApiFormItem>
    {/if}
    <ApiFormItem
      label={m.settings_items_synonyms()}
      name="synonyms"
      bind:value={synonyms}
    />
    <p class="info">{ m.settings_items_synonyms_info() }</p>
    {#if canHaveParent}
      <ApiFormItem
        label={m.settings_items_parent()}
        name="parentId"
        type="select"
        bind:value={parentId}
      >
        <option value=""></option>
        {#each data.parentCandidates as candidate (candidate.id)}
          <option value={candidate.id}>{candidate.name}</option>
        {/each}
      </ApiFormItem>
      <p class="info">{ m.settings_items_parent_info() }</p>
    {/if}
    {#if variants.length > 0}
      <ApiFormItem
        label={m.settings_items_selectable()}
        name="selectable"
        type="checkbox"
        bind:value={selectable}
      />
      <p class="info">{ m.settings_items_selectable_info() }</p>
    {/if}
    {#snippet additionalButtons()}
      {#if data.item}
        <button type="button" class="error" onclick={() => deleteDialog?.showModal()}>
          { m.settings_items_delete() }
        </button>
      {/if}
    {/snippet}
  </ApiForm>
</article>

{#if canHaveVariants}
  <article>
    <h2>{ m.settings_items_variants() }</h2>
    <div class="action-row">
      {#each variants as variant (variant.id)}
        <a role="button" href={resolve('/(authenticated)/settings/items/[item]', { item: variant.id })}>
          {variant.name}
        </a>
      {/each}
    </div>
    <footer>
      <a role="button" href={resolve(`/settings/items/add?parent=${id}`)}>
        { m.settings_items_add_variant() }
      </a>
    </footer>
  </article>
{/if}

{#if data.item}
  <dialog bind:this={deleteDialog}>
    <ApiForm
      submitAction={deleteItem}
      onSuccess={resolve('/settings/items')}
      submitButtonText={m.generic_confirm()}
      warnOnUnsavedChanges={false}
    >
      <h2>{m.settings_items_delete()}</h2>
      <p>{ m.settings_items_delete_single_info() }</p>
      {#snippet additionalButtons()}
        <button
          type="button"
          onclick={() => deleteDialog?.close()}
        >
          <Undo2 />
          { m.generic_cancel() }
        </button>
      {/snippet}
    </ApiForm>
  </dialog>
{/if}

<style>
    .info {
        margin-top: 0;
    }
</style>
