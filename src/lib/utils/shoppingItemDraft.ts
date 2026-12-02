// The items a user is about to add to the shopping list. They stay on the device until they are saved or cancelled, so
// reloading the page or resolving an item on another page doesn't lose them. localStorage works the same in the
// browser and the Capacitor WebView.
import { redirect } from '@sveltejs/kit';
import { goto } from '$app/navigation';
import { resolve } from '$app/paths';
import { getApiClient } from '$lib/apiClient';
import type { ShoppingItemResolution } from '$lib/backend/api/shopping';
import { getLocale } from '$lib/paraglide/runtime.js';

export type DraftItem = {
  amount: string,
  name: string,
  // Only set for new items, which need a category.
  categoryId?: string | null
};

// An item that needs a decision on one of the resolve pages, before it can go into the list.
export type PendingItem = DraftItem & (
  | { resolution: 'similar', suggestion: string, keepAllowed: boolean }
  | { resolution: 'unknown' }
  // Selectable base items are offered next to their variants.
  | { resolution: 'variant', selectable: boolean, variants: { id: string, name: string }[] }
);

// An item in the input fields. Resolved is set while an item from the list is edited and its name stays the same, so
// it doesn't need to be checked again.
export type DraftInput = DraftItem & { resolved?: boolean };

export type ShoppingItemDraft = {
  items: DraftItem[],
  input: DraftInput,
  pending: PendingItem | null
};

const emptyInput = (): DraftInput => ({ amount: '', name: '' });

// Scoped per user, since several accounts can share one browser.
const storageKey = (userId: string) => `shopping_item_draft_${userId}`;
// Items of the previous add flow, which are taken over once.
const legacyStorageKey = (userId: string) => `staged_shopping_items_${userId}`;

export function getDraft(userId: string): ShoppingItemDraft {
  try {
    const draft = JSON.parse(localStorage.getItem(storageKey(userId)) ?? 'null');
    if (draft && Array.isArray(draft.items)) {
      return { items: draft.items, input: draft.input ?? emptyInput(), pending: draft.pending ?? null };
    }

    const legacyItems = JSON.parse(localStorage.getItem(legacyStorageKey(userId)) ?? 'null');
    if (Array.isArray(legacyItems)) {
      localStorage.removeItem(legacyStorageKey(userId));
      const items = legacyItems.map(({ name, amount, categoryId }) => ({ name, amount, categoryId }));
      setDraft(userId, { items, input: emptyInput(), pending: null });

      return { items, input: emptyInput(), pending: null };
    }
  } catch {
    // A broken entry is treated like an empty draft.
  }

  return { items: [], input: emptyInput(), pending: null };
}

export function setDraft(userId: string, draft: ShoppingItemDraft) {
  localStorage.setItem(storageKey(userId), JSON.stringify(draft));
}

export function updateDraft(userId: string, update: (draft: ShoppingItemDraft) => ShoppingItemDraft) {
  setDraft(userId, update(getDraft(userId)));
}

export function clearDraft(userId: string) {
  localStorage.removeItem(storageKey(userId));
}

/**
 * Moves the pending item into the list and clears the input fields, e.g. after a decision on a resolve page.
 */
export function acceptPendingItem(userId: string, item: DraftItem) {
  updateDraft(userId, (draft) => ({
    items: [...draft.items, { amount: item.amount, name: item.name, categoryId: item.categoryId ?? null }],
    input: emptyInput(),
    pending: null
  }));
}

/**
 * Drops the pending item and puts it back into the input fields, so nothing typed gets lost on cancel.
 */
export function restorePendingItem(userId: string) {
  updateDraft(userId, (draft) => ({
    ...draft,
    input: draft.pending ? { amount: draft.pending.amount, name: draft.pending.name } : draft.input,
    pending: null
  }));
}

export async function resolveItemName(name: string, checkSimilar = true): Promise<ShoppingItemResolution> {
  const client = getApiClient();
  const response = await client.api.shopping.resolveItem.$post({
    json: { name, locale: getLocale(), checkSimilar }
  });
  if (!response.ok) {
    throw new Error(`Resolving item failed: ${response.status}`);
  }

  return response.json();
}

/**
 * Turns a resolution into the pending item that needs a decision, or null if the item can go into the list directly.
 * The resolved name is taken over, so the item gets the spelling of the existing one.
 */
export function toPendingItem(item: DraftItem, resolution: ShoppingItemResolution): PendingItem | null {
  const amount = item.amount;
  switch (resolution.status) {
    case 'known':
      return null;
    case 'similar':
      return {
        amount,
        name: resolution.name,
        resolution: 'similar',
        suggestion: resolution.suggestion,
        keepAllowed: resolution.keepAllowed
      };
    case 'unknown':
      return { amount, name: resolution.name, resolution: 'unknown' };
    case 'variant':
      return {
        amount,
        name: resolution.name,
        resolution: 'variant',
        selectable: resolution.selectable,
        variants: resolution.variants
      };
  }
}

/**
 * Stores the item as pending and opens the page to resolve it. With saveAfterResolve, that page saves the whole list
 * right away instead of going back to the add page. The resolve page replaces the current history entry, unless it is
 * opened from the add page, so going back always ends up on the add page.
 */
export async function openResolvePage(userId: string, item: PendingItem, saveAfterResolve: boolean, replaceState: boolean) {
  updateDraft(userId, (draft) => ({ ...draft, pending: item }));

  const query = saveAfterResolve ? '?saveAfterResolve=true' : '';
  switch (item.resolution) {
    case 'similar':
      return goto(resolve(`/shopping/item/add/typo${query}`), { replaceState });
    case 'unknown':
      return goto(resolve(`/shopping/item/add/category${query}`), { replaceState });
    case 'variant':
      return goto(resolve(`/shopping/item/add/variant${query}`), { replaceState });
  }
}

export async function returnToAddPage() {
  await goto(resolve('/shopping/item/add'), { replaceState: true });
}

/**
 * Sends all items of the draft to be added to the shopping list. The server only adds them, if none of them needs a
 * decision anymore.
 */
export async function postDraft(userId: string) {
  const { items } = getDraft(userId);
  const client = getApiClient();

  return client.api.shopping.items.$post({
    json: items.map(({ amount, name, categoryId }) => ({ amount, name, categoryId: categoryId ?? null }))
  });
}

// The response of a successful postDraft().
type PostDraftResult = {
  committed: boolean,
  items: {
    name: string,
    amount: string,
    needsCategory: boolean,
    needsVariant: boolean,
    variants: { id: string, name: string }[]
  }[]
};

/**
 * Finishes saving after a successful postDraft(). If the server found an item that still needs a decision (e.g. its
 * category was deleted in the meantime), that item is taken out of the list and its resolve page is opened.
 */
export async function handleSavedDraft(userId: string, result: PostDraftResult, replaceState: boolean) {
  if (result.committed) {
    clearDraft(userId);
    await goto(resolve('/shopping'), { replaceState });

    return;
  }

  const index = result.items.findIndex(item => item.needsCategory || item.needsVariant);
  const unresolved = result.items[index];
  const item: PendingItem = unresolved.needsVariant
    // The server only asks for variants of base items that aren't selectable.
    ? {
      amount: unresolved.amount,
      name: unresolved.name,
      resolution: 'variant',
      selectable: false,
      variants: unresolved.variants
    }
    : { amount: unresolved.amount, name: unresolved.name, resolution: 'unknown' };
  updateDraft(userId, (draft) => ({ ...draft, items: draft.items.toSpliced(index, 1) }));

  await openResolvePage(userId, item, true, replaceState);
}

/**
 * Called by the resolve pages after the pending item has been decided. Either goes back to the add page, or saves the
 * whole list right away.
 */
export async function finishResolving(userId: string, saveAfterResolve: boolean) {
  if (!saveAfterResolve) {
    await returnToAddPage();

    return;
  }

  const response = await postDraft(userId);
  if (response.ok) {
    await handleSavedDraft(userId, await response.json(), true);
  } else {
    // The add page saves again on its own and shows the errors next to the list.
    await goto(resolve('/shopping/item/add?save=true'), { replaceState: true });
  }
}

/**
 * Loads the pending item for a resolve page. Without a matching one (e.g. after it has been decided and the page is
 * opened again via history), the add page is shown instead.
 */
export function loadPendingItem<T extends PendingItem['resolution']>(userId: string, resolution: T) {
  const pending = getDraft(userId).pending;
  if (!pending || pending.resolution !== resolution) {
    redirect(302, resolve('/shopping/item/add'));
  }

  return pending as Extract<PendingItem, { resolution: T }>;
}
