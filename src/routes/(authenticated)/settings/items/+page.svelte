<script lang="ts">
  import { resolve } from '$app/paths';
  import type { ShoppingItem } from '$lib/backend/db/schema';
  import * as m from '$lib/paraglide/messages.js';

  let { data } = $props();

  const byName = (a: ShoppingItem, b: ShoppingItem) => a.name.localeCompare(b.name);

  // Variants are always in the category of their base item and listed with it.
  let variantsByParent = $derived(Map.groupBy(
    data.categories.flatMap(category => category.shoppingItems).filter(item => item.parentId).toSorted(byName),
    item => item.parentId as string
  ));

  // Sorted by name instead of list priority, since items are looked up here.
  let categories = $derived(data.categories
    .filter(category => category.shoppingItems.length > 0)
    .map(category => {
      const items = category.shoppingItems.filter(item => !item.parentId).toSorted(byName);

      return {
        ...category,
        regularItems: items.filter(item => !variantsByParent.has(item.id)),
        baseItems: items.filter(item => variantsByParent.has(item.id))
      };
    }));
</script>

{#snippet itemButton(item: ShoppingItem, classes = '')}
  <a role="button" class={classes} href={resolve('/(authenticated)/settings/items/[item]', { item: item.id })}>
    {item.name}
    {#if item.synonyms.length > 0}
      <small>({item.synonyms.join(', ')})</small>
    {/if}
  </a>
{/snippet}

<div class="action-bar">
  <a role="button" href={resolve('/settings/items/add')}>{ m.settings_items_add() }</a>
  <a role="button" href={resolve('/settings/items/merge')}>{ m.settings_items_merge_headline() }</a>
</div>
{#if categories.length === 0}
  <article>{m.settings_items_empty()}</article>
{:else}
  <div class="single-col-wrapper">
    {#each categories as category (category.id)}
      <article>
        <h2>{category.name}</h2>
        {#if category.regularItems.length > 0}
          <div class="action-row">
            {#each category.regularItems as item (item.id)}
              {@render itemButton(item)}
            {/each}
          </div>
        {/if}
        {#each category.baseItems as item (item.id)}
          <div class="base-item">
            <!-- Base items that can't be added themselves are set apart from their variants. -->
            {@render itemButton(item, item.selectable ? '' : 'secondary')}
            <div class="action-row variants">
              {#each variantsByParent.get(item.id) ?? [] as variant (variant.id)}
                {@render itemButton(variant, 'tertiary')}
              {/each}
            </div>
          </div>
        {/each}
      </article>
    {/each}
  </div>
{/if}

<style>
    .base-item {
        margin-top: 0.75rem;
    }

    .variants {
        margin-top: 0.5rem;
        padding-left: 1rem;
        border-left: 2px solid var(--btn-tertiary-bg);
    }
</style>
