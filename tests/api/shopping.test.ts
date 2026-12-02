import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { addHousehold, call, initiate, request, startTestBackend } from '../helpers/backend';

const backend = await startTestBackend();

beforeEach(backend.reset);
afterAll(backend.close);

type Item = { id: string; name: string; amount: string; active: boolean; categoryId: string };
type AddResult = {
  committed: boolean;
  items: {
    name: string;
    categoryId: string | null;
    needsCategory: boolean;
    needsVariant: boolean;
    variants: { id: string; name: string }[];
  }[];
};

async function addCategory(token: string, name: string) {
  await call('/shopping/category', { method: 'POST', token, body: { id: null, name } });
  const categories = await call<{ id: string; name: string }[]>('/shopping/categoriesWithItems', { token });

  return categories.find((category) => category.name === name)!;
}

const addItems = (token: string, body: unknown) => call<AddResult>('/shopping/items', { method: 'POST', token, body });

describe('adding items', () => {
  it('writes nothing while an unknown item has no category', async () => {
    const token = await initiate();
    const food = await addCategory(token, 'Food');
    await addItems(token, [{ name: 'Milk', amount: '', categoryId: food.id }]);
    await call('/shopping/deactivateItems', {
      method: 'POST',
      token,
      body: { itemIds: (await call<Item[]>('/shopping/items', { token })).map((item) => item.id) }
    });

    const result = await addItems(token, [{ name: 'milk', amount: '1l' }, { name: ' Bread ', amount: '' }]);

    expect(result.committed).toBe(false);
    expect(result.items).toEqual([
      { name: 'milk', amount: '1l', categoryId: null, needsCategory: false, needsVariant: false, variants: [] },
      { name: 'Bread', amount: '', categoryId: null, needsCategory: true, needsVariant: false, variants: [] }
    ]);
    const items = await call<Item[]>('/shopping/items', { token });
    expect(items.map((item) => [item.name, item.active])).toEqual([['Milk', false]]);
  });

  it('adds new and reactivates known items once every category is set', async () => {
    const token = await initiate();
    const food = await addCategory(token, 'Food');
    await addItems(token, [{ name: 'Milk', amount: '', categoryId: food.id }]);
    await call('/shopping/deactivateItems', {
      method: 'POST',
      token,
      body: { itemIds: (await call<Item[]>('/shopping/items', { token })).map((item) => item.id) }
    });

    const result = await addItems(token, [
      { name: 'milk', amount: '1l' },
      { name: 'Bread', amount: '', categoryId: food.id },
      // The same new name twice must not create a duplicate.
      { name: 'Bread', amount: '2', categoryId: food.id }
    ]);

    expect(result.committed).toBe(true);
    const items = await call<Item[]>('/shopping/items', { token });
    expect(items.map((item) => [item.name, item.active]).sort()).toEqual([['Bread', true], ['Milk', true]]);
    expect(items.find((item) => item.name === 'Milk')!.amount).toBe('1l');
  });

  it('ignores categories of other households', async () => {
    const aliceToken = await initiate('Home', 'alice');
    const dave = await addHousehold(aliceToken, 'Other', 'dave');
    const garden = await addCategory(aliceToken, 'Garden');

    const result = await addItems(dave.token, [{ name: 'Shovel', amount: '', categoryId: garden.id }]);

    expect(result.committed).toBe(false);
    expect(result.items[0].needsCategory).toBe(true);
    expect(await call<Item[]>('/shopping/items', { token: dave.token })).toEqual([]);
  });
});

describe('names per household', () => {
  it('allows the same item and category names in different households', async () => {
    const aliceToken = await initiate('Home', 'alice');
    const dave = await addHousehold(aliceToken, 'Other', 'dave');
    const aliceFood = await addCategory(aliceToken, 'Food');
    const daveFood = await addCategory(dave.token, 'Food');

    expect((await addItems(aliceToken, [{ name: 'Milk', amount: '', categoryId: aliceFood.id }])).committed).toBe(true);
    expect((await addItems(dave.token, [{ name: 'Milk', amount: '', categoryId: daveFood.id }])).committed).toBe(true);

    expect((await call<Item[]>('/shopping/items', { token: dave.token })).map((item) => item.name)).toEqual(['Milk']);
  });
});

describe('similar items', () => {
  const findSimilar = (token: string, names: string[], locale = 'de') =>
    call<Record<string, Item | null>>('/shopping/similarItems', { method: 'POST', token, body: { names, locale } });

  async function setUpItems(names: string[]) {
    const token = await initiate();
    const food = await addCategory(token, 'Food');
    await addItems(token, names.map((name) => ({ name, amount: '', categoryId: food.id })));

    return token;
  }

  it('matches typos, plurals and accents', async () => {
    const token = await setUpItems(['Milch', 'Tomate', 'Nuss', 'Joghurt', 'Käse']);

    const result = await findSimilar(token, ['Tomaten', 'Nüsse', 'Jogurt', 'Kase', 'Bio Milch']);

    expect(Object.fromEntries(Object.entries(result).map(([name, item]) => [name, item?.name ?? null]))).toEqual({
      Tomaten: 'Tomate',
      Nüsse: 'Nuss',
      Jogurt: 'Joghurt',
      Kase: 'Käse',
      'Bio Milch': 'Milch'
    });
  });

  it('keeps exact matches and different items apart', async () => {
    const token = await setUpItems(['Eis', 'Milchreis', 'Milch']);

    const result = await findSimilar(token, ['milch', 'Reis', 'Brot']);

    expect(result).toEqual({ milch: null, Reis: null, Brot: null });
  });

  it('only matches items of the own household', async () => {
    const aliceToken = await setUpItems(['Tomate']);
    const dave = await addHousehold(aliceToken, 'Other', 'dave');

    expect(await findSimilar(dave.token, ['Tomaten'])).toEqual({ Tomaten: null });
  });
});

describe('resolving a single item', () => {
  const resolveItem = (token: string, name: string, checkSimilar?: boolean) =>
    call<Record<string, unknown>>('/shopping/resolveItem', { method: 'POST', token, body: { name, locale: 'de', checkSimilar } });

  async function setUpItems(names: string[]) {
    const token = await initiate();
    const food = await addCategory(token, 'Food');
    await addItems(token, names.map((name) => ({ name, amount: '', categoryId: food.id })));

    return token;
  }

  it('takes over the spelling of existing items', async () => {
    const token = await setUpItems(['Milch']);

    expect(await resolveItem(token, ' milch ')).toEqual({ status: 'known', name: 'Milch' });
  });

  it('suggests similar items for typos', async () => {
    const token = await setUpItems(['Joghurt']);

    expect(await resolveItem(token, 'Jogurt'))
      .toEqual({ status: 'similar', name: 'Jogurt', suggestion: 'Joghurt', keepAllowed: true });
  });

  it('treats confirmed names as unknown', async () => {
    const token = await setUpItems(['Joghurt']);

    expect(await resolveItem(token, 'Jogurt', false)).toEqual({ status: 'unknown', name: 'Jogurt' });
    expect(await resolveItem(token, 'Brot')).toEqual({ status: 'unknown', name: 'Brot' });
  });

  it('does not allow keeping a synonym of another item', async () => {
    const token = await initiate();
    const food = await addCategory(token, 'Food');
    await request('/shopping/item', {
      method: 'POST', token, body: { id: null, name: 'Karotte', categoryId: food.id, synonyms: ['Möhre'] }
    });

    expect(await resolveItem(token, 'Möhre'))
      .toEqual({ status: 'similar', name: 'Möhre', suggestion: 'Karotte', keepAllowed: false });
  });
});

describe('item settings', () => {
  type ItemWithSynonyms = Item & { synonyms: string[] };

  const saveItem = (token: string, body: { id: string | null; name: string; categoryId?: string; synonyms: string[] }) =>
    request('/shopping/item', { method: 'POST', token, body });
  const findSimilar = (token: string, names: string[]) =>
    call<Record<string, Item | null>>('/shopping/similarItems', { method: 'POST', token, body: { names, locale: 'de' } });
  const similarNames = async (token: string, names: string[]) =>
    Object.fromEntries(Object.entries(await findSimilar(token, names)).map(([name, item]) => [name, item?.name ?? null]));

  async function setUpItems(names: string[]) {
    const token = await initiate();
    const food = await addCategory(token, 'Food');
    if (names.length > 0) {
      await addItems(token, names.map((name) => ({ name, amount: '', categoryId: food.id })));
    }
    const items = await call<Item[]>('/shopping/items', { token });

    return { token, food, item: (name: string) => items.find((item) => item.name === name)! };
  }

  it('creates inactive items with synonyms', async () => {
    const { token, food } = await setUpItems([]);

    const response = await saveItem(token, { id: null, name: 'Karotte', categoryId: food.id, synonyms: ['Möhre'] });

    expect(response.status).toBe(200);
    const items = await call<ItemWithSynonyms[]>('/shopping/items', { token });
    expect(items.map((item) => [item.name, item.categoryId, item.active, item.synonyms]))
      .toEqual([['Karotte', food.id, false, ['Möhre']]]);
  });

  it('requires a category for new items', async () => {
    const { token } = await setUpItems([]);

    expect((await saveItem(token, { id: null, name: 'Karotte', synonyms: [] })).status).toBe(400);
  });

  it('renames items and cleans up their synonyms', async () => {
    const { token, item } = await setUpItems(['Karrote']);

    await saveItem(token, { id: item('Karrote').id, name: 'Karotte', synonyms: [' Möhre ', '', 'möhre', 'Mohrrübe'] });

    const updated = await call<ItemWithSynonyms>(`/shopping/item/${item('Karrote').id}`, { token });
    expect([updated.name, updated.synonyms]).toEqual(['Karotte', ['Möhre', 'Mohrrübe']]);
  });

  it('rejects names of other items', async () => {
    const { token, item } = await setUpItems(['Karotte', 'Gurke']);

    expect((await saveItem(token, { id: item('Gurke').id, name: 'karotte', synonyms: [] })).status).toBe(400);
    // Changing the case of the own name is fine.
    expect((await saveItem(token, { id: item('Gurke').id, name: 'gurke', synonyms: [] })).status).toBe(200);
  });

  it('rejects names that are synonyms of other items', async () => {
    const { token, food, item } = await setUpItems(['Karotte', 'Gurke']);
    await saveItem(token, { id: item('Karotte').id, name: 'Karotte', synonyms: ['Möhre'] });

    expect((await saveItem(token, { id: item('Gurke').id, name: 'mohre', synonyms: [] })).status).toBe(400);
    expect((await saveItem(token, { id: null, name: 'Möhre', categoryId: food.id, synonyms: [] })).status).toBe(400);
  });

  it('rejects new items named like a synonym, even with a category', async () => {
    const { token, food, item } = await setUpItems(['Karotte']);
    await saveItem(token, { id: item('Karotte').id, name: 'Karotte', synonyms: ['Möhre'] });

    const response = await request('/shopping/items', {
      method: 'POST',
      token,
      body: [{ name: 'Gurke', amount: '' }, { name: 'möhre', amount: '', categoryId: food.id }]
    });

    expect(response.status).toBe(400);
    expect(JSON.parse((await response.json()).error.message)).toEqual([expect.objectContaining({
      path: ['form'],
      message: 'shopping_add_items_synonym_taken',
      params: { name: 'möhre', item: 'Karotte' }
    })]);
    expect((await call<Item[]>('/shopping/items', { token })).map((item) => item.name)).toEqual(['Karotte']);
    // The item itself can still be added.
    expect((await addItems(token, [{ name: 'Karotte', amount: '' }])).committed).toBe(true);
  });

  it('rejects synonyms that are item names or synonyms of other items', async () => {
    const { token, item } = await setUpItems(['Karotte', 'Möhre', 'Klopapier']);
    await saveItem(token, { id: item('Klopapier').id, name: 'Klopapier', synonyms: ['Toilettenpapier'] });

    const status = async (synonyms: string[]) =>
      (await saveItem(token, { id: item('Karotte').id, name: 'Karotte', synonyms })).status;

    expect(await status(['MÖHRE'])).toBe(400);
    expect(await status(['karotte'])).toBe(400);
    expect(await status(['Toilettenpapier'])).toBe(400);
    // The own synonyms can be saved again.
    expect(await status(['Rübe'])).toBe(200);
    expect(await status(['Rübe', 'Mohrrübe'])).toBe(200);
  });

  it('corrects synonyms, their plurals and accents to the item', async () => {
    const { token, item } = await setUpItems(['Karotte', 'Toilettenpapier']);
    await saveItem(token, { id: item('Karotte').id, name: 'Karotte', synonyms: ['Möhre'] });
    await saveItem(token, { id: item('Toilettenpapier').id, name: 'Toilettenpapier', synonyms: ['Klopapier'] });

    expect(await similarNames(token, ['möhre', 'Möhren', 'Mohre', 'Klopapier', 'Gurke'])).toEqual({
      möhre: 'Karotte',
      Möhren: 'Karotte',
      Mohre: 'Karotte',
      Klopapier: 'Toilettenpapier',
      Gurke: null
    });
  });

  it('only finds items of the own household', async () => {
    const { token, item } = await setUpItems(['Karotte']);
    const dave = await addHousehold(token, 'Other', 'dave');

    expect((await request(`/shopping/item/${item('Karotte').id}`, { token: dave.token })).status).toBe(404);
    expect((await saveItem(dave.token, { id: item('Karotte').id, name: 'Gurke', synonyms: [] })).status).toBe(404);
  });
});

describe('merging items', () => {
  type Candidate = Item & { synonyms: string[] };
  type Purchase = { id: string; shoppingItems: { itemId: string }[] };

  const candidates = (token: string) => call<Candidate[][]>('/shopping/mergeCandidates?locale=de', { token });
  const groupNames = async (token: string) => (await candidates(token)).map((group) => group.map((item) => item.name));
  const items = (token: string) => call<(Item & { synonyms: string[] })[]>('/shopping/items', { token });
  const itemId = async (token: string, name: string) => (await items(token)).find((item) => item.name === name)!.id;
  type MergeBody = { itemIds: string[]; mainItemId: string; name: string; synonyms: string[]; categoryId: string };
  const merge = (token: string, body: MergeBody) =>
    request('/shopping/mergeItems', { method: 'POST', token, body });

  // Puts the items on the list, stages all of them and commits the purchase.
  async function purchase(token: string, names: string[], categoryId: string) {
    await addItems(token, names.map((name) => ({ name, amount: '', categoryId })));
    for (const name of names) {
      await call('/shopping/stagePurchaseItem', { method: 'POST', token, body: { itemId: await itemId(token, name) } });
    }
    await call('/shopping/commitPurchase', { method: 'POST', token });
  }

  it('groups similar items, also via synonyms', async () => {
    const token = await initiate();
    const food = await addCategory(token, 'Food');
    await addItems(token, ['Tomate', 'Tomaten', 'Tomatte', 'Milch', 'Milchreis', 'Karotte', 'Möhren']
      .map((name) => ({ name, amount: '', categoryId: food.id })));
    await call('/shopping/item', {
      method: 'POST',
      token,
      body: { id: await itemId(token, 'Karotte'), name: 'Karotte', synonyms: ['Möhre'] }
    });

    expect(await groupNames(token)).toEqual([['Karotte', 'Möhren'], ['Tomate', 'Tomaten', 'Tomatte']]);
  });

  it('stops suggesting items marked as different', async () => {
    const token = await initiate();
    const food = await addCategory(token, 'Food');
    await addItems(token, ['Nuss', 'Nüsse'].map((name) => ({ name, amount: '', categoryId: food.id })));

    const [group] = await candidates(token);
    await call('/shopping/dismissMergeCandidates', {
      method: 'POST',
      token,
      body: { itemIds: group.map((item) => item.id) }
    });

    expect(await candidates(token)).toEqual([]);
  });

  it('moves purchases, names and the list state into the main item', async () => {
    const token = await initiate();
    const bathroom = await addCategory(token, 'Bathroom');
    const misc = await addCategory(token, 'Misc');
    for (let i = 0; i < 5; i++) {
      await purchase(token, ['Toilettenpapier'], bathroom.id);
    }
    for (let i = 0; i < 4; i++) {
      await purchase(token, ['Klopapier'], misc.id);
    }
    // Bought together once, which has to count as one purchase afterward.
    await purchase(token, ['Toilettenpapier', 'Klopapier'], bathroom.id);
    await addItems(token, [{ name: 'Klopapier', amount: '2' }]);
    const mainItemId = await itemId(token, 'Toilettenpapier');
    const otherItemId = await itemId(token, 'Klopapier');
    await call('/shopping/item', { method: 'POST', token, body: { id: otherItemId, name: 'Klopapier', synonyms: ['WC-Papier'] } });

    const response = await merge(token, {
      itemIds: [mainItemId, otherItemId],
      mainItemId,
      name: 'Toilettenpapier',
      synonyms: ['Klopapier', 'WC-Papier'],
      categoryId: misc.id
    });

    expect(response.status).toBe(200);
    expect((await items(token)).map((item) => [item.name, item.categoryId, item.active, item.amount, item.synonyms]))
      .toEqual([['Toilettenpapier', misc.id, true, '2', ['Klopapier', 'WC-Papier']]]);
    const purchases = await call<Purchase[]>('/shopping/purchases', { token });
    expect(purchases).toHaveLength(10);
    expect(purchases.every((entry) => entry.shoppingItems.length === 1 && entry.shoppingItems[0].itemId === mainItemId))
      .toBe(true);
    // The stats are recalculated right away: 5 + 4 + 1 shared purchase.
    await call('/shopping/deactivateItems', { method: 'POST', token, body: { itemIds: [mainItemId] } });
    const suggestions = await call<{ name: string; purchaseCount: number }[]>('/shopping/itemSuggestions', { token });
    expect(suggestions.map((suggestion) => [suggestion.name, suggestion.purchaseCount])).toEqual([['Toilettenpapier', 10]]);
  });

  it('keeps a staged item staged', async () => {
    const token = await initiate();
    const food = await addCategory(token, 'Food');
    await addItems(token, ['Nuss', 'Nüsse'].map((name) => ({ name, amount: '', categoryId: food.id })));
    const otherItemId = await itemId(token, 'Nüsse');
    await call('/shopping/stagePurchaseItem', { method: 'POST', token, body: { itemId: otherItemId } });

    const nuss = await itemId(token, 'Nuss');
    await merge(token, { itemIds: [nuss, otherItemId], mainItemId: nuss, name: 'Nuss', synonyms: [], categoryId: food.id });

    const activePurchase = await call<{ stagedItemsForUser: { name: string }[] }>('/shopping/activePurchase', { token });
    expect(activePurchase.stagedItemsForUser.map((item) => item.name)).toEqual(['Nuss']);
  });

  it('drops a typo, keeping its purchases', async () => {
    const token = await initiate();
    const food = await addCategory(token, 'Food');
    await purchase(token, ['Jogurt'], food.id);
    await purchase(token, ['Joghurt'], food.id);
    const typo = await itemId(token, 'Jogurt');
    const joghurt = await itemId(token, 'Joghurt');

    // The typo lives on under the correct name, which is the other item's.
    const response = await merge(token, {
      itemIds: [typo, joghurt],
      mainItemId: typo,
      name: 'Joghurt',
      synonyms: [],
      categoryId: food.id
    });

    expect(response.status).toBe(200);
    expect((await items(token)).map((item) => [item.id, item.name, item.synonyms])).toEqual([[typo, 'Joghurt', []]]);
    const purchases = await call<Purchase[]>('/shopping/purchases', { token });
    expect(purchases.map((entry) => entry.shoppingItems.map((item) => item.itemId))).toEqual([[typo], [typo]]);
  });

  it('rejects names and synonyms of items outside the merge', async () => {
    const token = await initiate();
    const food = await addCategory(token, 'Food');
    await addItems(token, ['Nuss', 'Nüsse', 'Mandel'].map((name) => ({ name, amount: '', categoryId: food.id })));
    const nuss = await itemId(token, 'Nuss');
    const itemIds = [nuss, await itemId(token, 'Nüsse')];
    const status = async (name: string, synonyms: string[]) =>
      (await merge(token, { itemIds, mainItemId: nuss, name, synonyms, categoryId: food.id })).status;

    expect(await status('Mandel', [])).toBe(400);
    expect(await status('Nuss', ['mandel'])).toBe(400);
    // The names of the merged items are free to use.
    expect(await status('Nüsse', ['Nuss'])).toBe(200);
  });

  it('drops synonyms that only differ from the name by case or accents', async () => {
    const token = await initiate();
    const food = await addCategory(token, 'Food');
    await addItems(token, ['Nuss', 'Nüsse'].map((name) => ({ name, amount: '', categoryId: food.id })));
    const nuss = await itemId(token, 'Nuss');
    const itemIds = [nuss, await itemId(token, 'Nüsse')];

    const response = await merge(token, { itemIds, mainItemId: nuss, name: 'Nuss', synonyms: ['nuss'], categoryId: food.id });

    expect(response.status).toBe(200);
    expect((await items(token)).map((item) => [item.name, item.synonyms])).toEqual([['Nuss', []]]);
  });

  it('rejects merges without other items and items of other households', async () => {
    const token = await initiate('Home', 'alice');
    const food = await addCategory(token, 'Food');
    await addItems(token, ['Nuss', 'Nüsse'].map((name) => ({ name, amount: '', categoryId: food.id })));
    const nuss = await itemId(token, 'Nuss');
    const dave = await addHousehold(token, 'Other', 'dave');
    const daveFood = await addCategory(dave.token, 'Food');
    await addItems(dave.token, [{ name: 'Nuss', amount: '', categoryId: daveFood.id }]);
    const body = { name: 'Nuss', synonyms: [], categoryId: food.id };

    expect((await merge(token, { ...body, itemIds: [nuss], mainItemId: nuss })).status).toBe(400);
    expect((await merge(token, { ...body, itemIds: [nuss, nuss], mainItemId: nuss })).status).toBe(400);
    const daveNuss = await itemId(dave.token, 'Nuss');
    expect((await merge(dave.token, {
      ...body,
      itemIds: [daveNuss, await itemId(token, 'Nüsse')],
      mainItemId: daveNuss,
      categoryId: daveFood.id
    })).status).toBe(404);
    expect((await request('/shopping/dismissMergeCandidates', {
      method: 'POST',
      token: dave.token,
      body: { itemIds: [nuss] }
    })).status).toBe(404);
    expect((await items(token)).map((item) => item.name).sort()).toEqual(['Nuss', 'Nüsse']);
  });
});

describe('ordering categories', () => {
  const order = async (token: string) =>
    (await call<{ name: string }[]>('/shopping/categoriesWithItems', { token })).map((category) => category.name);
  const move = (token: string, path: string, categoryId: string) =>
    call(`/shopping/${path}`, { method: 'POST', token, body: { categoryId } });

  it('moves a category to the start or the end', async () => {
    const token = await initiate();
    const [a, b, c] = [await addCategory(token, 'A'), await addCategory(token, 'B'), await addCategory(token, 'C')];

    await move(token, 'moveCategoryToStart', c.id);
    expect((await order(token))[0]).toBe('C');

    await move(token, 'moveCategoryToEnd', c.id);
    await move(token, 'moveCategoryToEnd', a.id);
    expect((await order(token)).slice(-3)).toEqual(['B', 'C', 'A']);

    // Moving the category that is already at the edge changes nothing.
    await move(token, 'moveCategoryToEnd', a.id);
    await move(token, 'moveCategoryToStart', b.id);
    await move(token, 'moveCategoryToStart', b.id);
    expect((await order(token))[0]).toBe('B');
  });
});

describe('variants', () => {
  type VariantItem = Item & { parentId: string | null; selectable: boolean };
  type ItemWithVariants = VariantItem & { children: VariantItem[] };

  type SaveBody = {
    id: string | null;
    name: string;
    categoryId?: string;
    synonyms: string[];
    parentId?: string | null;
    selectable?: boolean;
  };
  const saveItem = (token: string, body: SaveBody) => request('/shopping/item', { method: 'POST', token, body });
  const updateItems = (token: string, body: { itemIds: string[]; categoryId?: string; parentId?: string | null }) =>
    request('/shopping/updateItems', { method: 'POST', token, body });
  const setParent = (token: string, itemIds: string[], parentId: string | null) =>
    updateItems(token, { itemIds, parentId });

  // A base item with variants, e.g. trash bags, and an unrelated item.
  async function setUpVariants(selectable: boolean) {
    const token = await initiate();
    const household = await addCategory(token, 'Household');
    await addItems(token, ['Trash bag', 'Plastic bag', 'Bio bag', 'Soap']
      .map((name) => ({ name, amount: '', categoryId: household.id })));
    let items = await call<VariantItem[]>('/shopping/items', { token });
    await call('/shopping/deactivateItems', { method: 'POST', token, body: { itemIds: items.map((item) => item.id) } });
    const item = (name: string) => items.find((other) => other.name === name)!;

    await setParent(token, [item('Plastic bag').id, item('Bio bag').id], item('Trash bag').id);
    await saveItem(token, { id: item('Trash bag').id, name: 'Trash bag', synonyms: [], selectable });
    items = await call<VariantItem[]>('/shopping/items', { token });

    return { token, household, item };
  }

  it('lists the variants of a base item', async () => {
    const { token, item } = await setUpVariants(true);

    const base = await call<ItemWithVariants>(`/shopping/item/${item('Trash bag').id}`, { token });

    expect(base.children.map((variant) => variant.name)).toEqual(['Bio bag', 'Plastic bag']);
    expect(item('Plastic bag').parentId).toBe(item('Trash bag').id);
  });

  it('asks for a variant of base items that are not selectable', async () => {
    const { token, item } = await setUpVariants(false);

    const result = await addItems(token, [{ name: 'trash bag', amount: '2' }, { name: 'Soap', amount: '' }]);

    expect(result.committed).toBe(false);
    expect(result.items[0].needsVariant).toBe(true);
    expect(result.items[0].variants.map((variant) => variant.name)).toEqual(['Bio bag', 'Plastic bag']);
    expect(result.items[1].needsVariant).toBe(false);
    expect((await call<Item[]>('/shopping/items', { token })).filter((other) => other.active)).toEqual([]);

    // Picking a variant adds everything.
    const picked = await addItems(token, [{ name: 'Bio bag', amount: '2' }, { name: 'Soap', amount: '' }]);

    expect(picked.committed).toBe(true);
    const active = (await call<Item[]>('/shopping/items', { token })).filter((other) => other.active);
    expect(active.map((other) => other.id).sort()).toEqual([item('Bio bag').id, item('Soap').id].sort());
  });

  it('resolves base items that are not selectable to their variants', async () => {
    const { token } = await setUpVariants(false);
    const resolveItem = (name: string) =>
      call<{ status: string, selectable?: boolean, variants?: { name: string }[] }>('/shopping/resolveItem', {
        method: 'POST', token, body: { name, locale: 'en' }
      });

    const base = await resolveItem('trash bag');
    expect(base.status).toBe('variant');
    expect(base.selectable).toBe(false);
    expect(base.variants?.map((variant) => variant.name)).toEqual(['Bio bag', 'Plastic bag']);
    expect((await resolveItem('Bio bag')).status).toBe('known');
  });

  it('offers selectable base items next to their variants', async () => {
    const { token } = await setUpVariants(true);

    const base = await call<{ status: string, selectable: boolean, variants: { name: string }[] }>(
      '/shopping/resolveItem', { method: 'POST', token, body: { name: 'Trash bag', locale: 'en' } }
    );

    expect(base.status).toBe('variant');
    expect(base.selectable).toBe(true);
    expect(base.variants.map((variant) => variant.name)).toEqual(['Bio bag', 'Plastic bag']);
  });

  it('adds selectable base items directly', async () => {
    const { token } = await setUpVariants(true);

    const result = await addItems(token, [{ name: 'Trash bag', amount: '' }]);

    expect(result.committed).toBe(true);
    expect(result.items[0].needsVariant).toBe(false);
  });

  it('only makes base items unselectable while they are not on the list', async () => {
    const { token, item } = await setUpVariants(true);
    await addItems(token, [{ name: 'Trash bag', amount: '' }]);

    const body = { id: item('Trash bag').id, name: 'Trash bag', synonyms: [] };
    expect((await saveItem(token, { ...body, selectable: false })).status).toBe(400);

    await call('/shopping/deactivateItems', { method: 'POST', token, body: { itemIds: [item('Trash bag').id] } });
    expect((await saveItem(token, { ...body, selectable: false })).status).toBe(200);
  });

  it('creates variants with a base item', async () => {
    const { token, household, item } = await setUpVariants(true);

    const response = await saveItem(token, {
      id: null, name: 'Misc bag', categoryId: household.id, synonyms: [], parentId: item('Trash bag').id
    });

    expect(response.status).toBe(200);
    const base = await call<ItemWithVariants>(`/shopping/item/${item('Trash bag').id}`, { token });
    expect(base.children.map((variant) => variant.name)).toEqual(['Bio bag', 'Misc bag', 'Plastic bag']);
  });

  it('only nests one level deep', async () => {
    const { token, item } = await setUpVariants(true);

    // A variant can't have variants.
    expect((await setParent(token, [item('Soap').id], item('Bio bag').id)).status).toBe(400);
    // A base item can't become a variant.
    expect((await setParent(token, [item('Trash bag').id], item('Soap').id)).status).toBe(400);
    // An item can't be its own variant.
    expect((await setParent(token, [item('Soap').id], item('Soap').id)).status).toBe(400);
    expect((await saveItem(token, {
      id: item('Soap').id, name: 'Soap', synonyms: [], parentId: item('Plastic bag').id
    })).status).toBe(400);
  });

  it('turns variants back into regular items', async () => {
    const { token, item } = await setUpVariants(true);

    expect((await setParent(token, [item('Bio bag').id], null)).status).toBe(200);

    const base = await call<ItemWithVariants>(`/shopping/item/${item('Trash bag').id}`, { token });
    expect(base.children.map((variant) => variant.name)).toEqual(['Plastic bag']);
  });

  it('keeps the variants of deleted base items as regular items', async () => {
    const { token, item } = await setUpVariants(false);

    await call('/shopping/deleteItems', { method: 'POST', token, body: { itemIds: [item('Trash bag').id] } });

    const items = await call<VariantItem[]>('/shopping/items', { token });
    expect(items.map((other) => [other.name, other.parentId]).sort()).toEqual([
      ['Bio bag', null], ['Plastic bag', null], ['Soap', null]
    ]);
  });

  it('rejects parents of other households', async () => {
    const { token, item } = await setUpVariants(true);
    const dave = await addHousehold(token, 'Other', 'dave');
    const daveCategory = await addCategory(dave.token, 'Household');
    await addItems(dave.token, [{ name: 'Sponge', amount: '', categoryId: daveCategory.id }]);
    const sponge = (await call<Item[]>('/shopping/items', { token: dave.token }))[0];

    expect((await setParent(dave.token, [sponge.id], item('Trash bag').id)).status).toBe(400);
  });

  it('moves variants to the main item when merging', async () => {
    const { token, household, item } = await setUpVariants(true);

    const response = await request('/shopping/mergeItems', {
      method: 'POST',
      token,
      body: {
        itemIds: [item('Soap').id, item('Trash bag').id],
        mainItemId: item('Soap').id,
        name: 'Bin bag',
        synonyms: [],
        categoryId: household.id
      }
    });

    expect(response.status).toBe(200);
    const base = await call<ItemWithVariants>(`/shopping/item/${item('Soap').id}`, { token });
    expect(base.children.map((variant) => variant.name)).toEqual(['Bio bag', 'Plastic bag']);
  });

  it('lets a variant take its base item\'s place when merging them', async () => {
    const { token, household, item } = await setUpVariants(true);

    const response = await request('/shopping/mergeItems', {
      method: 'POST',
      token,
      body: {
        itemIds: [item('Bio bag').id, item('Trash bag').id],
        mainItemId: item('Bio bag').id,
        name: 'Bag',
        synonyms: [],
        categoryId: household.id
      }
    });

    expect(response.status).toBe(200);
    const merged = await call<ItemWithVariants>(`/shopping/item/${item('Bio bag').id}`, { token });
    expect([merged.parentId, merged.children.map((variant) => variant.name)]).toEqual([null, ['Plastic bag']]);
  });

  it('rejects merges that would nest variants', async () => {
    const { token, household, item } = await setUpVariants(true);
    await saveItem(token, {
      id: null, name: 'Liquid soap', categoryId: household.id, synonyms: [], parentId: item('Soap').id
    });

    // The merged item stays a variant of "Trash bag", so it can't take over "Liquid soap".
    const response = await request('/shopping/mergeItems', {
      method: 'POST',
      token,
      body: {
        itemIds: [item('Plastic bag').id, item('Soap').id],
        mainItemId: item('Plastic bag').id,
        name: 'Plastic bag',
        synonyms: [],
        categoryId: household.id
      }
    });

    expect(response.status).toBe(400);
  });

  it('puts variants into the category of their base item', async () => {
    const { token, household, item } = await setUpVariants(true);
    const bathroom = await addCategory(token, 'Bathroom');
    await addItems(token, [{ name: 'Toilet paper', amount: '', categoryId: bathroom.id }]);
    const categoryOf = async (name: string) =>
      (await call<VariantItem[]>('/shopping/items', { token })).find((other) => other.name === name)!.categoryId;

    // A new variant ignores the given category.
    await saveItem(token, {
      id: null, name: 'Misc bag', categoryId: bathroom.id, synonyms: [], parentId: item('Trash bag').id
    });
    expect(await categoryOf('Misc bag')).toBe(household.id);

    // An existing item moves into the base item's category, both on its own and in bulk.
    const toiletPaper = (await call<VariantItem[]>('/shopping/items', { token }))
      .find((other) => other.name === 'Toilet paper')!;
    await saveItem(token, { id: toiletPaper.id, name: 'Toilet paper', synonyms: [], parentId: item('Trash bag').id });
    expect(await categoryOf('Toilet paper')).toBe(household.id);

    await setParent(token, [toiletPaper.id], null);
    await updateItems(token, { itemIds: [toiletPaper.id], categoryId: bathroom.id });
    await setParent(token, [toiletPaper.id], item('Soap').id);
    expect(await categoryOf('Toilet paper')).toBe(household.id);

    // Turning it back into a regular item keeps the category.
    await setParent(token, [toiletPaper.id], null);
    expect(await categoryOf('Toilet paper')).toBe(household.id);
  });

  it('moves base items and their variants together', async () => {
    const { token, household, item } = await setUpVariants(true);
    const garden = await addCategory(token, 'Garden');
    const moveTo = (itemId: string, categoryId: string) => updateItems(token, { itemIds: [itemId], categoryId });
    const categories = async () => Object.fromEntries((await call<VariantItem[]>('/shopping/items', { token }))
      .map((other) => [other.name, other.categoryId]));

    // Moving a variant moves its base item and the other variants.
    await moveTo(item('Bio bag').id, garden.id);
    expect(await categories()).toEqual({
      'Trash bag': garden.id, 'Plastic bag': garden.id, 'Bio bag': garden.id, 'Soap': household.id
    });

    // Moving the base item moves its variants.
    await moveTo(item('Trash bag').id, household.id);
    expect(await categories()).toEqual({
      'Trash bag': household.id, 'Plastic bag': household.id, 'Bio bag': household.id, 'Soap': household.id
    });
  });

  it('moves an existing item via its settings, together with its variants', async () => {
    const { token, household, item } = await setUpVariants(true);
    const garden = await addCategory(token, 'Garden');
    const categories = async () => Object.fromEntries((await call<VariantItem[]>('/shopping/items', { token }))
      .map((other) => [other.name, other.categoryId]));

    expect((await saveItem(token, {
      id: item('Trash bag').id, name: 'Trash bag', categoryId: garden.id, synonyms: [], selectable: true
    })).status).toBe(200);
    expect(await categories()).toEqual({
      'Trash bag': garden.id, 'Plastic bag': garden.id, 'Bio bag': garden.id, 'Soap': household.id
    });

    // A variant stays with its base item, whatever category is sent.
    await saveItem(token, {
      id: item('Bio bag').id, name: 'Bio bag', categoryId: household.id, synonyms: [], parentId: item('Trash bag').id
    });
    expect((await categories())['Bio bag']).toBe(garden.id);
  });

  it('only changes the fields that are sent when updating several items', async () => {
    const { token, household, item } = await setUpVariants(true);
    const garden = await addCategory(token, 'Garden');
    const items = async () => Object.fromEntries((await call<VariantItem[]>('/shopping/items', { token }))
      .map((other) => [other.name, [other.categoryId, other.parentId]]));

    // Only the category: the variants stay variants.
    expect((await updateItems(token, { itemIds: [item('Plastic bag').id, item('Soap').id], categoryId: garden.id }))
      .status).toBe(200);
    expect(await items()).toEqual({
      'Trash bag': [garden.id, null],
      'Plastic bag': [garden.id, item('Trash bag').id],
      'Bio bag': [garden.id, item('Trash bag').id],
      'Soap': [garden.id, null]
    });

    // Turned into regular items and moved at once: they leave without their former base item.
    expect((await updateItems(token, {
      itemIds: [item('Plastic bag').id, item('Bio bag').id], parentId: null, categoryId: household.id
    })).status).toBe(200);
    expect(await items()).toEqual({
      'Trash bag': [garden.id, null],
      'Plastic bag': [household.id, null],
      'Bio bag': [household.id, null],
      'Soap': [garden.id, null]
    });
  });

  it('rejects unknown categories and items of other households when updating items', async () => {
    const { token, item } = await setUpVariants(true);
    const dave = await addHousehold(token, 'Other', 'dave');
    const daveCategory = await addCategory(dave.token, 'Household');

    expect((await updateItems(token, { itemIds: [item('Soap').id], categoryId: daveCategory.id })).status).toBe(404);
    expect((await updateItems(dave.token, { itemIds: [item('Soap').id], parentId: null })).status).toBe(404);
  });

  it('applies the category of a merge to the whole group', async () => {
    const { token, item } = await setUpVariants(true);
    const garden = await addCategory(token, 'Garden');

    const response = await request('/shopping/mergeItems', {
      method: 'POST',
      token,
      body: {
        itemIds: [item('Plastic bag').id, item('Soap').id],
        mainItemId: item('Plastic bag').id,
        name: 'Plastic bag',
        synonyms: ['Soap'],
        categoryId: garden.id
      }
    });

    expect(response.status).toBe(200);
    const items = await call<VariantItem[]>('/shopping/items', { token });
    expect(items.map((other) => [other.name, other.categoryId]).sort()).toEqual([
      ['Bio bag', garden.id], ['Plastic bag', garden.id], ['Trash bag', garden.id]
    ]);
  });

  it('does not suggest base items that are not selectable', async () => {
    const { token, item } = await setUpVariants(true);
    const trashBag = item('Trash bag').id;
    for (let index = 0; index < 8; index++) {
      await addItems(token, [{ name: 'Trash bag', amount: '' }]);
      await call('/shopping/stagePurchaseItem', { method: 'POST', token, body: { itemId: trashBag } });
      await call('/shopping/commitPurchase', { method: 'POST', token });
    }
    const suggestedIds = async () =>
      (await call<{ id: string }[]>('/shopping/itemSuggestions', { token })).map((suggestion) => suggestion.id);

    expect(await suggestedIds()).toContain(trashBag);

    await saveItem(token, { id: trashBag, name: 'Trash bag', synonyms: [], selectable: false });

    expect(await suggestedIds()).not.toContain(trashBag);
  });
});
