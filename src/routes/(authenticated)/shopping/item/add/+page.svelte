<script lang="ts">
  import { ArrowRight, Pencil, Trash } from '@lucide/svelte';
  import { onMount, tick } from 'svelte';
  import { goto } from '$app/navigation';
  import { resolve } from '$app/paths';
  import ApiForm from '$lib/components/ApiForm.svelte';
  import * as m from '$lib/paraglide/messages.js';
  import { addToast } from '$lib/stores/toast';
  import {
    type DraftInput,
    type DraftItem,
    getDraft,
    handleSavedDraft,
    openResolvePage,
    postDraft,
    resolveItemName,
    setDraft,
    toPendingItem
  } from '$lib/utils/shoppingItemDraft';
  import { maxVisibleSuggestions } from '$lib/utils/suggestionHelper';

  let { data } = $props();

  // The user can't change while the page is open.
  // svelte-ignore state_referenced_locally
  const userId = data.logged_in_user.id;
  const initialDraft = getDraft(userId);

  let items: DraftItem[] = $state(initialDraft.items);
  let input: DraftInput = $state(initialDraft.input);

  // While the typed name is checked on the server.
  let resolving = $state(false);

  let amountRef: HTMLInputElement;
  let nameRef: HTMLInputElement;
  let saveButton: HTMLButtonElement;

  const isInputEmpty = () => input.amount.trim().length === 0 && input.name.trim().length === 0;

  // Written right away instead of in an effect, so the draft is up to date before a resolve page is opened.
  function persist() {
    setDraft(userId, { items: $state.snapshot(items), input: $state.snapshot(input), pending: null });
  }

  async function focusAmount() {
    await tick();
    amountRef?.focus();
  }

  /**
   * Moves the input into the list. If the item needs a decision first, its resolve page is opened instead. Returns true,
   * if the page stays open, i.e. the input was added or there was nothing to add.
   */
  async function addInput(saveAfterResolve: boolean): Promise<boolean> {
    const item: DraftItem = { amount: input.amount.trim(), name: input.name.trim(), categoryId: input.categoryId };

    if (item.name.length === 0) {
      // An amount without a name can't be added.
      if (item.amount.length > 0) {
        nameRef?.focus();

        return false;
      }

      return true;
    }

    // An edited item was already checked when it was added. As long as its name isn't changed, it keeps its category or
    // picked variant.
    if (!input.resolved) {
      resolving = true;
      try {
        const resolution = await resolveItemName(item.name);
        const pendingItem = toPendingItem(item, resolution);
        if (pendingItem) {
          persist();
          await openResolvePage(userId, pendingItem, saveAfterResolve, false);

          return false;
        }

        // Takes over the spelling of the existing item.
        item.name = resolution.name;
      } catch (error) {
        console.error(error);
        addToast({ message: m.form_error_generic(), type: 'error' });

        return false;
      } finally {
        resolving = false;
      }
    }

    items.push({ amount: item.amount, name: item.name, categoryId: item.categoryId ?? null });
    input = { amount: '', name: '' };
    persist();
    await focusAmount();

    return true;
  }

  function editItem(index: number) {
    const [item] = items.splice(index, 1);
    input = { ...item, resolved: true };
    persist();
    nameRef?.focus();
  }

  function deleteItem(index: number) {
    items.splice(index, 1);
    persist();
  }

  function addSuggestion(name: string) {
    items.push({ amount: '', name, categoryId: null });
    persist();
  }

  // Show the first few suggestions that aren't in the list yet, so picked ones get replaced by the next in line.
  let visibleSuggestions = $derived(
    data.suggestions
      .filter(suggestion => !items.some(item => item.name === suggestion.name))
      .slice(0, maxVisibleSuggestions)
  );

  function handleAmountKeyDown(e: KeyboardEvent) {
    if (e.key === 'Enter') {
      e.preventDefault();
      nameRef?.focus();
    }
  }

  async function handleNameKeyDown(e: KeyboardEvent) {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (!resolving) {
        await addInput(false);
      }
    }
  }

  function handleNameInput() {
    // A changed name may be an existing item, or need a different category or variant.
    input.categoryId = null;
    input.resolved = false;
    persist();
  }

  async function save() {
    // The button is gone from currentTarget after awaiting, so the form is taken from the bound button.
    const form = saveButton.form;

    // A filled input is added first, so nothing typed is lost. If it needs a decision, the resolve page saves afterwards.
    if (!isInputEmpty() && !(await addInput(true))) {
      return;
    }

    form?.requestSubmit();
  }

  async function submitAction() {
    return postDraft(userId);
  }

  async function onSuccess(response: Response) {
    await handleSavedDraft(userId, await response.json(), false);
  }

  onMount(async () => {
    if (data.saveOnLoad) {
      // Removes the parameter, so reloading doesn't save again.
      await goto(resolve('/shopping/item/add'), { replaceState: true, noScroll: true, keepFocus: true });
      saveButton.form?.requestSubmit();
    } else {
      amountRef?.focus();
    }
  });
</script>

<article>
  <div class="header">
    <h4>{m.shopping_add_items()}</h4>
  </div>
  <ApiForm {submitAction} submitButtonHidden {onSuccess} warnOnUnsavedChanges={false} invalidateOnSuccess={false}>
    {#if items.length > 0}
      <ul class="item-list">
        {#each items as item, index (index)}
          <li>
            <span class="item-amount">{item.amount}</span>
            <span class="item-name">{item.name}</span>
            <button
              type="button"
              class="tertiary"
              title={m.generic_edit()}
              aria-label={m.generic_edit()}
              disabled={!isInputEmpty() || resolving}
              onclick={() => editItem(index)}
            >
              <Pencil />
            </button>
            <button
              type="button"
              class="tertiary"
              title={m.generic_delete()}
              aria-label={m.generic_delete()}
              onclick={() => deleteItem(index)}
            >
              <Trash />
            </button>
          </li>
        {/each}
      </ul>
    {/if}

    <div class="input-row">
      <div class="input-field input-amount">
        <label for="amount">{m.generic_amount()}</label>
        <input
          class="input"
          id="amount"
          name="amount"
          type="text"
          bind:this={amountRef}
          bind:value={input.amount}
          oninput={persist}
          onkeydown={handleAmountKeyDown}
        />
      </div>
      <div class="input-field input-name">
        <label for="name">{m.generic_name()}</label>
        <input
          class="input"
          id="name"
          name="name"
          type="text"
          bind:this={nameRef}
          bind:value={input.name}
          oninput={handleNameInput}
          onkeydown={handleNameKeyDown}
        />
      </div>
      <button
        type="button"
        title={m.shopping_add_items_add_to_list()}
        aria-label={m.shopping_add_items_add_to_list()}
        disabled={resolving}
        onclick={() => addInput(false)}
      >
        <ArrowRight />
      </button>
    </div>

    {#if visibleSuggestions.length > 0}
      {m.shopping_add_items_suggestions()}
      <div class="suggestion-box">
        {#each visibleSuggestions as suggestion(suggestion.name)}
          <button class="tertiary" type="button" onclick={() => addSuggestion(suggestion.name)}>
            {suggestion.name}
          </button>
        {/each}
      </div>
    {/if}
    {#snippet additionalButtons()}
      <button type="button" bind:this={saveButton} onclick={save} disabled={resolving}>{ m.generic_save() }</button>
    {/snippet}
  </ApiForm>
</article>

<style>
    .header {
        display: flex;
        justify-content: space-between;
    }

    .item-list {
        list-style: none;
        padding: 0;
        margin: 1rem 0 0.5rem;
    }

    .item-list li {
        display: flex;
        align-items: center;
        gap: 0.5rem;
    }

    .item-amount {
        width: 5rem;
        flex-shrink: 0;
        overflow-wrap: anywhere;
    }

    .item-name {
        flex-grow: 1;
        overflow-wrap: anywhere;
    }

    .input-row {
        display: flex;
        align-items: flex-end;
        gap: 0.5rem;
        margin-top: 1rem;
        margin-bottom: 1rem;
    }

    .input-field {
        display: flex;
        flex-direction: column;
    }

    .input-amount {
        width: 5rem;
        flex-shrink: 0;
    }

    .input-name {
        flex-grow: 1;
        min-width: 0;
    }

    .suggestion-box {
        display: flex;
        flex-direction: column;
        gap: 0.5rem;
        margin-bottom: 0.5rem;
    }
</style>
