import type { PageLoad } from './$types';
import { loadPendingItem } from '$lib/utils/shoppingItemDraft';

export const load: PageLoad = async ({ parent, url }) => {
  const { logged_in_user } = await parent();

  return {
    item: loadPendingItem(logged_in_user.id, 'similar'),
    saveAfterResolve: url.searchParams.get('saveAfterResolve') === 'true'
  };
};
