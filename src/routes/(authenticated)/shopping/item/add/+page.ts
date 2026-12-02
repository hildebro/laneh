import type { PageLoad } from './$types';
import { getApiClient } from '$lib/apiClient';
import * as m from '$lib/paraglide/messages.js';
import { handleApiLoad } from '$lib/utils/apiHelper';
import { restorePendingItem } from '$lib/utils/shoppingItemDraft';
import { shuffleByRank } from '$lib/utils/suggestionHelper';

export const load: PageLoad = async ({ fetch, parent, url }) => {
  const client = getApiClient(fetch);
  const { logged_in_user } = await parent();

  // Coming back from a resolve page without a decision (e.g. with the browser's back button) puts the item back into
  // the input fields.
  restorePendingItem(logged_in_user.id);

  return {
    // Shuffled once per visit, so the suggestions don't change while picking.
    suggestions: shuffleByRank(await handleApiLoad(client.api.shopping.itemSuggestions.$get())),
    // Set by resolve pages whose save failed, so the errors are shown here.
    saveOnLoad: url.searchParams.get('save') === 'true',
    help_text: m.shopping_add_items_help()
  };
};
