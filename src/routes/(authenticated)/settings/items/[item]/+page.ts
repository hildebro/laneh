import type { PageLoad } from './$types';
import { getApiClient } from '$lib/apiClient';
import { handleApiLoad } from '$lib/utils/apiHelper';

export const load: PageLoad = async ({ params, url, fetch }) => {
  const client = getApiClient(fetch);

  // Variants are only one level deep, so only items that aren't variants themselves can become a parent.
  const items = await handleApiLoad(client.api.shopping.items.$get());
  const parentCandidates = items
    .filter(item => !item.parentId && item.id !== params.item)
    .toSorted((a, b) => a.name.localeCompare(b.name));

  // New items need a category, existing ones are moved in the bulk edit settings.
  if (params.item === 'add') {
    // "Add variant" on a base item links here with the base item preselected.
    const parent = parentCandidates.find(item => item.id === url.searchParams.get('parent')) ?? null;

    return {
      item: null,
      parent,
      parentCandidates,
      categories: await handleApiLoad(client.api.shopping.categoriesWithItems.$get())
    };
  }

  return {
    item: await handleApiLoad(client.api.shopping.item[':id'].$get({ param: { id: params.item } })),
    parent: null,
    parentCandidates,
    categories: []
  };
};
