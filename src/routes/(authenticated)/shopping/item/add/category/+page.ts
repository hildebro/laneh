import type { PageLoad } from './$types';
import { getApiClient } from '$lib/apiClient';
import { handleApiLoad } from '$lib/utils/apiHelper';
import { loadPendingItem } from '$lib/utils/shoppingItemDraft';

export const load: PageLoad = async ({ fetch, parent, url }) => {
  const client = getApiClient(fetch);
  const { logged_in_user } = await parent();

  return {
    item: loadPendingItem(logged_in_user.id, 'unknown'),
    saveAfterResolve: url.searchParams.get('saveAfterResolve') === 'true',
    selectableCategories: await handleApiLoad(client.api.shopping.categoriesWithItems.$get())
  };
};
