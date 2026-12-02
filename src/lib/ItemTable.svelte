<script lang="ts">
  import type { ShoppingCategoryWithRelation, ShoppingItem } from '$lib/backend/db/schema';
  import { normalizeSearch } from '$lib/itemEditor';
  import * as m from '$lib/paraglide/messages.js';

  let {
    categories,
    selected = $bindable([]),
    onOpen
  }: {
    categories: ShoppingCategoryWithRelation[],
    selected?: string[],
    onOpen: (item: ShoppingItem) => void
  } = $props();

  // All items are always listed, the filters keep the page short instead.
  let search = $state('');
  let categoryFilter = $state('');
  let onListOnly = $state(false);

  const byName = (a: ShoppingItem, b: ShoppingItem) => a.name.localeCompare(b.name);

  function matches(item: ShoppingItem, query: string) {
    if (onListOnly && !item.active) {
      return false;
    }

    return !query || [item.name, ...item.synonyms].some(name => normalizeSearch(name).includes(query));
  }

  type Row = { item: ShoppingItem, variant: boolean };

  // Variants are always in the category of their base item and listed right below it. A base item is kept as context,
  // if only some of its variants match. If the base item matches, all of its variants are shown.
  let groups = $derived.by(() => {
    const query = normalizeSearch(search.trim());

    return categories
      .filter(category => !categoryFilter || category.id === categoryFilter)
      .map(category => {
        const variantsByParent = Map.groupBy(
          category.shoppingItems.filter(item => item.parentId).toSorted(byName),
          item => item.parentId as string
        );
        const rows: Row[] = category.shoppingItems
          .filter(item => !item.parentId)
          .toSorted(byName)
          .flatMap(item => {
            const variants = variantsByParent.get(item.id) ?? [];
            const baseMatches = matches(item, query);
            const shownVariants = baseMatches && !onListOnly
              ? variants
              : variants.filter(variant => matches(variant, query));
            if (!baseMatches && shownVariants.length === 0) {
              return [];
            }

            return [{ item, variant: false }, ...shownVariants.map(variant => ({ item: variant, variant: true }))];
          });

        return { category, rows };
      })
      .filter(group => group.rows.length > 0);
  });

  // While items are selected, a tap on a row selects or deselects it instead of opening it.
  function activate(item: ShoppingItem) {
    if (selected.length === 0) {
      onOpen(item);
    } else if (selected.includes(item.id)) {
      selected = selected.filter(id => id !== item.id);
    } else {
      selected = [...selected, item.id];
    }
  }

  let hasItems = $derived(categories.some(category => category.shoppingItems.length > 0));
</script>

{#if !hasItems}
  <article>{m.settings_items_empty()}</article>
{:else}
  <div class="filters">
    <input type="search" placeholder={m.settings_items_search()} aria-label={m.settings_items_search()} bind:value={search} />
    <select aria-label={m.generic_category()} bind:value={categoryFilter}>
      <option value="">{m.settings_items_all_categories()}</option>
      {#each categories as category (category.id)}
        <option value={category.id}>{category.name}</option>
      {/each}
    </select>
    <label>
      <input type="checkbox" bind:checked={onListOnly} />
      {m.settings_items_on_list_only()}
    </label>
  </div>

  {#if groups.length === 0}
    <article>{m.settings_items_no_results()}</article>
  {:else}
    <article class="item-table">
      <div class="row header" aria-hidden="true">
        <span></span>
        <span class="main">
          <span>{m.generic_name()}</span>
          <span>{m.settings_items_synonyms()}</span>
          <span>{m.settings_items_on_list()}</span>
        </span>
      </div>
      {#each groups as group (group.category.id)}
        <h2>{group.category.name}</h2>
        <ul>
          {#each group.rows as row (row.item.id)}
            <li class="row" class:variant={row.variant} class:selected={selected.includes(row.item.id)}>
              <input type="checkbox" value={row.item.id} bind:group={selected} aria-label={row.item.name} />
              <button
                type="button"
                class="main"
                aria-pressed={selected.length > 0 ? selected.includes(row.item.id) : undefined}
                onclick={() => activate(row.item)}
              >
                <span class="name" class:muted={!row.variant && !row.item.selectable}>{row.item.name}</span>
                <span class="synonyms">{row.item.synonyms.join(', ')}</span>
                <span class="on-list">
                  {#if row.item.active}
                    <span class="badge">{row.item.amount || m.settings_items_on_list()}</span>
                  {/if}
                </span>
              </button>
            </li>
          {/each}
        </ul>
      {/each}
    </article>
  {/if}
{/if}

<style>
    .filters {
        width: 100%;
        max-width: var(--max-width);
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 0.75rem;
    }

    .filters input[type="search"] {
        flex: 1 1 14rem;
    }

    .filters select {
        flex: 0 1 14rem;
    }

    .item-table {
        width: 100%;
        max-width: var(--max-width);
        padding: 0.5rem 0;
    }

    .item-table h2 {
        margin: 1rem 1rem 0.25rem;
        font-size: 1.1rem;
    }

    ul {
        list-style: none;
        padding: 0;
        margin: 0;
    }

    li {
        margin: 0;
    }

    /* Phones: two lines per item, the synonyms below the name. */
    .row {
        display: grid;
        grid-template-columns: auto 1fr;
        align-items: center;
        gap: 0.75rem;
        padding: 0.25rem 1rem;
        border-top: var(--default-border-width) solid var(--border-main);
    }

    .row:hover {
        background-color: var(--table-row-hover);
    }

    .row.selected {
        background-color: var(--table-header-bg);
    }

    .row.variant {
        padding-left: 2rem;
    }

    .row.variant .main {
        border-left: 2px solid var(--btn-tertiary-bg);
        padding-left: 0.75rem;
    }

    .row.header {
        display: none;
    }

    /* The whole rest of the row is one button: name and synonyms stacked, the badge next to them. */
    .main {
        display: grid;
        grid-template-columns: minmax(0, 1fr) auto;
        column-gap: 0.75rem;
        align-items: center;
        width: 100%;
        min-width: 0;
        padding: 0.4rem 0;

        background: none;
        color: inherit;
        border-radius: 0;
        text-align: left;
    }

    button.main:hover {
        background: none;
        color: var(--btn-primary-bg);
    }

    .name {
        grid-area: 1 / 1;
        font-weight: 500;
    }

    .on-list {
        grid-area: 1 / 2 / 3 / 3;
    }

    /* Base items that can't be added themselves, only their variants. */
    .name.muted {
        color: var(--text-muted);
    }

    .synonyms {
        grid-area: 2 / 1;
        font-size: 0.85rem;
        color: var(--text-muted);
        overflow-wrap: anywhere;
    }

    .synonyms:empty {
        display: none;
    }

    .badge {
        display: inline-block;
        padding: 0.1rem 0.5rem;
        border-radius: 9999px;
        font-size: 0.8rem;
        white-space: nowrap;
        background-color: var(--btn-secondary-bg);
        color: var(--btn-secondary-text);
    }

    /* Wider screens: the same rows as aligned columns below a header. */
    @media (min-width: 44rem) {
        .row {
            grid-template-columns: 2.5rem 1fr;
        }

        .row.header {
            display: grid;
            font-size: 0.85rem;
            font-weight: 600;
            color: var(--text-muted);
            background-color: var(--table-header-bg);
            border-top: none;
        }

        .main {
            grid-template-columns: minmax(0, 2fr) minmax(0, 3fr) 8rem;
            gap: 1rem;
        }

        .name, .synonyms, .on-list {
            grid-area: auto;
        }

        .synonyms:empty {
            display: block;
        }

        .row.header .main {
            padding: 0.4rem 0;
        }
    }
</style>
