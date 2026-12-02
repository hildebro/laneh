import { zValidator } from '@hono/zod-validator';
import { Hono } from 'hono';
import type { AppEnv } from '$lib/backend/api/types';
import {
  addNotification,
  addShoppingCategory,
  addShoppingItems,
  assignCategoryToShoppingItems,
  assignParentToShoppingItems,
  countActiveShoppingItems,
  createShoppingItem,
  createShoppingPurchase,
  deactivateShoppingItems,
  deleteCategory,
  deleteShoppingItems,
  dismissShoppingItemMergeCandidates,
  fetchLastPurchaseDate,
  findActiveItemsByCategory,
  findAllPurchases,
  findAllShoppingCategories,
  findAllShoppingItems,
  findShoppingCategory,
  findShoppingItem,
  findShoppingItemById,
  findShoppingItemMergeCandidates,
  findShoppingItemVariants,
  findShoppingItemWithSynonym,
  findShoppingItemWithVariants,
  findSimilarShoppingItems,
  findTakenSynonym,
  findVariantsOfShoppingItems,
  getItemAddSuggestions,
  mergeShoppingItems,
  moveCategoryOrderDown,
  moveCategoryOrderToEnd,
  moveCategoryOrderToStart,
  moveCategoryOrderUp,
  stagePurchaseItem,
  unstagePurchaseItem,
  updateShoppingCategory,
  updateShoppingItem
} from '$lib/backend/db/functions';
import { isLocalRuntime } from '$lib/backend/runtime';
import * as m from '$lib/paraglide/messages.js';
import { locales } from '$lib/paraglide/runtime.js';
import { z } from '$lib/zod';

// Fields that are left out stay as they are, so several items can be edited at once without overwriting what differs.
const updateItemsSchema = z.object({
  itemIds: z.array(z.string().nonempty()).nonempty(),
  // Moves the items, together with their base items and variants. Ignored for items that become variants.
  categoryId: z.string().nonempty().optional(),
  // Makes the items variants of another item. With null, they become regular items again.
  parentId: z.string().nonempty().nullable().optional()
});

const itemActionSchema = z.object({
  itemIds: z.array(z.string()).nonempty()
});

const categoryActionSchema = z.object({
  categoryId: z.string().nonempty()
});

const categorySchema = z.object({
  id: z.union([z.string().nonempty(), z.null()]),
  name: z.string().nonempty()
});

const itemsSchema = z.array(z.object({
  amount: z.string().trim(),
  name: z.string().trim(),
  categoryId: z.string().nullish()
}))
  .transform((data) => {
    return data
      .filter(item => item.name.length > 0);
  })
  .refine(
    (data) => {
      return data.length > 0;
    },
    {
      message: 'shopping_add_items_empty',
      path: ['form']
    }
  );

const similarItemsSchema = z.object({
  names: z.array(z.string().trim().nonempty()),
  locale: z.enum(locales)
});

const resolveItemSchema = z.object({
  name: z.string().trim().nonempty(),
  locale: z.enum(locales),
  // Off for names the user already confirmed, e.g. an accepted correction.
  checkSimilar: z.boolean().default(true)
});

// What has to happen before a single item can be put on the list.
export type ShoppingItemResolution =
  // An existing item that can be added as it is.
  | { status: 'known', name: string }
  // Most likely a typo of an existing item. Keeping the name isn't allowed, if it's the synonym of another item.
  | { status: 'similar', name: string, suggestion: string, keepAllowed: boolean }
  // A new item, which needs a category.
  | { status: 'unknown', name: string }
  // A base item, whose variant should be picked. Selectable base items can also be picked themselves.
  | { status: 'variant', name: string, selectable: boolean, variants: { id: string, name: string }[] };

// Empty entries are dropped and duplicates (ignoring case) only kept once.
const synonymsSchema = z.array(z.string().trim())
  .transform((synonyms) => synonyms.filter((synonym, index) => synonym.length > 0
    && synonyms.findIndex((other) => other.toLowerCase() === synonym.toLowerCase()) === index));

const itemSchema = z.object({
  id: z.union([z.string().nonempty(), z.null()]),
  name: z.string().trim().nonempty(),
  // Needed for new regular items. Existing ones are moved with their variants, variants use the category of their base
  // item.
  categoryId: z.string().nullish(),
  synonyms: synonymsSchema,
  // Makes the item a variant of another item.
  parentId: z.string().nonempty().nullish().transform((parentId) => parentId ?? null),
  // Whether a base item can be put on the list itself, or one of its variants has to be picked.
  selectable: z.boolean().default(true)
});

// Same as the unaccent(lower()) comparison in the database, e.g. "Möhre" and "mohre" are the same.
const normalizeName = (name: string) => name.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();

/**
 * Item names and synonyms are unique together across a household. Checks the name and synonyms meant for the given items
 * against all other items. Returns the error to respond with, if they collide.
 */
async function validateItemNames(name: string, synonyms: string[], ownItemIds: string[]) {
  const sameName = await findShoppingItem(name);
  if (sameName && !ownItemIds.includes(sameName.id)) {
    return formError('name', 'settings_items_name_taken', { name: sameName.name });
  }

  const synonymItem = await findShoppingItemWithSynonym(name, ownItemIds);
  if (synonymItem) {
    return formError('name', 'settings_items_name_is_synonym', { name, item: synonymItem.name });
  }

  const ownName = synonyms.find((synonym) => normalizeName(synonym) === normalizeName(name));
  const taken = ownName ? { synonym: ownName, item: name } : await findTakenSynonym(ownItemIds, synonyms);
  if (taken) {
    return formError('synonyms', 'settings_items_synonym_taken', taken);
  }

  return null;
}

/**
 * Items are only nested one level deep: the parent has to be a regular or base item, and items with variants can't
 * become variants themselves. Returns the error to respond with, if the given items can't become variants of the parent.
 */
async function validateItemParent(itemIds: string[], parentId: string | null, path: string) {
  if (!parentId) {
    return null;
  }

  // Also rules out parents of other households, since foreign keys ignore row level security.
  const parent = await findShoppingItemById(parentId);
  if (!parent || itemIds.includes(parentId)) {
    return formError(path, 'settings_items_parent_invalid');
  }
  if (parent.parentId) {
    return formError(path, 'settings_items_parent_is_variant', { item: parent.name });
  }

  if ((await findVariantsOfShoppingItems(itemIds)).length > 0) {
    return formError(path, 'settings_items_parent_has_variants');
  }

  return null;
}

function formError(path: string, message: string, params?: Record<string, string>) {
  return new z.ZodError([{ code: 'custom', path: [path], message, params }]);
}

const mergeCandidatesSchema = z.object({
  locale: z.enum(locales)
});

// Too few items are reported as a form error, since they are picked via checkboxes.
const mergeItemsSchema = z.object({
  itemIds: z.array(z.string().nonempty()),
  // The merged items live on in the one with this id, but get the name and synonyms below.
  mainItemId: z.string().nonempty(),
  name: z.string().trim().nonempty(),
  synonyms: synonymsSchema,
  categoryId: z.string().nonempty()
});

const stagingItemSchema = z.object({
  itemId: z.string().nonempty()
})

const shoppingRouter = new Hono<AppEnv>()
  .get('/activeCount', async (c) => {
    return c.json(await countActiveShoppingItems());
  })
  .get('/lastPurchaseDate', async (c) => {
    return c.json(await fetchLastPurchaseDate());
  })
  .get('/hasNoCategories', async (c) => {
    const categories = await findAllShoppingCategories();

    return c.json(categories.length === 0);
  })
  .post('/category', zValidator('json', categorySchema), async (c) => {
    const category = c.req.valid('json');

    if (!category.id) {
      await addShoppingCategory(category.name);
    } else {
      await updateShoppingCategory(category.id, category.name);
    }

    return c.json(category);
  })
  .delete('/category/:id', async (c) => {
    const categoryId = c.req.param('id');
    const category = await findShoppingCategory(categoryId);
    if (!category) {
      return c.json({ error: m.error_category_not_found() }, 404);
    }

    if (category.shoppingItems.length > 0) {
      const error = new z.ZodError([
        {
          code: 'custom',
          path: ['form'],
          message: 'settings_categories_delete_invalid'
        }
      ]);

      return c.json({ success: false, error }, 400);
    }

    await deleteCategory(categoryId);

    return c.json(category);
  })
  .get('/category/:id', async (c) => {
    const categoryId = c.req.param('id');
    const category = await findShoppingCategory(categoryId);
    if (!category) {
      return c.json({ error: m.error_category_not_found() }, 404);
    }

    return c.json(category);
  })
  .get('/categoriesWithItems', async (c) => {
    return c.json(await findAllShoppingCategories());
  })
  .get('/categoriesWithActiveItems', async (c) => {
    return c.json(await findActiveItemsByCategory());
  })
  .get('/items', async (c) => {
    return c.json(await findAllShoppingItems());
  })
  .post('/items', zValidator('json', itemsSchema), async (c) => {
    const items = c.req.valid('json');

    // A reverted correction may leave a name that is another item's synonym. Existing names are fine, they are the item.
    for (const { name } of items) {
      const synonymItem = !(await findShoppingItem(name)) && await findShoppingItemWithSynonym(name);
      if (synonymItem) {
        const error = formError('form', 'shopping_add_items_synonym_taken', { name, item: synonymItem.name });

        return c.json({ success: false, error }, 400);
      }
    }

    return c.json({ success: true, ...(await addShoppingItems(items)) });
  })
  .post('/similarItems', zValidator('json', similarItemsSchema), async (c) => {
    const { names, locale } = c.req.valid('json');

    return c.json(await findSimilarShoppingItems(names, locale));
  })
  .post('/resolveItem', zValidator('json', resolveItemSchema), async (c) => {
    const { name, locale, checkSimilar } = c.req.valid('json');

    let result: ShoppingItemResolution = { status: 'unknown', name };

    const item = await findShoppingItem(name);
    if (item) {
      // A base item without any variants can be added itself, even if it isn't selectable.
      const variants = await findShoppingItemVariants(item.id);
      result = variants.length > 0
        ? {
          status: 'variant',
          name: item.name,
          selectable: item.selectable,
          variants: variants.map(({ id, name }) => ({ id, name }))
        }
        : { status: 'known', name: item.name };
    } else if (checkSimilar) {
      const similarItem = (await findSimilarShoppingItems([name], locale))[name];
      if (similarItem) {
        const keepAllowed = !(await findShoppingItemWithSynonym(name));
        result = { status: 'similar', name, suggestion: similarItem.name, keepAllowed };
      }
    }

    return c.json(result);
  })
  .get('/itemSuggestions', async (c) => {
    return c.json(await getItemAddSuggestions());
  })
  .get('/item/:id', async (c) => {
    const item = await findShoppingItemWithVariants(c.req.param('id'));
    if (!item) {
      return c.json({ error: m.error_item_not_found() }, 404);
    }

    return c.json(item);
  })
  .post('/item', zValidator('json', itemSchema), async (c) => {
    const { id, name, categoryId, synonyms, parentId, selectable } = c.req.valid('json');

    const error = await validateItemNames(name, synonyms, id ? [id] : [])
      ?? await validateItemParent(id ? [id] : [], parentId, 'parentId');
    if (error) {
      return c.json({ success: false, error }, 400);
    }

    if (id) {
      const item = await findShoppingItemById(id);
      if (!item) {
        return c.json({ error: m.error_item_not_found() }, 404);
      }

      // Otherwise the list would hold an item that can't be added anymore.
      if (item.selectable && !selectable && item.active) {
        return c.json({ success: false, error: formError('selectable', 'settings_items_selectable_active') }, 400);
      }

      if (!parentId && categoryId && !(await findShoppingCategory(categoryId))) {
        return c.json({ error: m.error_category_not_found() }, 404);
      }

      await updateShoppingItem(id, { name, synonyms, parentId, selectable });
      // Variants are moved along with their base item instead.
      if (!parentId && categoryId) {
        await assignCategoryToShoppingItems([id], categoryId);
      }
    } else {
      // Variants always go into the category of their base item.
      const itemCategoryId = parentId ? (await findShoppingItemById(parentId))!.categoryId : categoryId;
      if (!itemCategoryId || !(await findShoppingCategory(itemCategoryId))) {
        return c.json({ success: false, error: formError('categoryId', 'form_invalid_nonempty') }, 400);
      }

      await createShoppingItem(itemCategoryId, name, synonyms, parentId);
    }

    return c.json({ success: true });
  })
  .get('/mergeCandidates', zValidator('query', mergeCandidatesSchema), async (c) => {
    return c.json(await findShoppingItemMergeCandidates(c.req.valid('query').locale));
  })
  .post('/mergeItems', zValidator('json', mergeItemsSchema), async (c) => {
    const { itemIds, mainItemId, name, synonyms, categoryId } = c.req.valid('json');

    const uniqueItemIds = [...new Set(itemIds)];
    if (uniqueItemIds.length < 2 || !uniqueItemIds.includes(mainItemId)) {
      return c.json({ success: false, error: formError('form', 'settings_items_merge_invalid') }, 400);
    }
    for (const itemId of uniqueItemIds) {
      if (!(await findShoppingItemById(itemId))) {
        return c.json({ error: m.error_item_not_found() }, 404);
      }
    }
    if (!(await findShoppingCategory(categoryId))) {
      return c.json({ error: m.error_category_not_found() }, 404);
    }

    // Merged names that only differ by case or accents from the new name would collide with it, so they are dropped.
    const mergedSynonyms = synonyms.filter((synonym) => normalizeName(synonym) !== normalizeName(name));

    const error = await validateItemNames(name, mergedSynonyms, uniqueItemIds);
    if (error) {
      return c.json({ success: false, error }, 400);
    }

    const otherItemIds = uniqueItemIds.filter((itemId) => itemId !== mainItemId);

    // The merged item keeps the parent of the main item, unless that is merged into it. It can't stay a variant, if it
    // takes over variants of the other items.
    const mainItem = (await findShoppingItemById(mainItemId))!;
    const mergedParentId = mainItem.parentId && !otherItemIds.includes(mainItem.parentId) ? mainItem.parentId : null;
    if (mergedParentId) {
      const variants = await findVariantsOfShoppingItems(uniqueItemIds);
      if (variants.some((variant) => !uniqueItemIds.includes(variant.id))) {
        return c.json({ success: false, error: formError('form', 'settings_items_merge_nested') }, 400);
      }
    }

    await mergeShoppingItems(mainItemId, otherItemIds, { name, synonyms: mergedSynonyms, categoryId });

    return c.json({ success: true });
  })
  .post('/updateItems', zValidator('json', updateItemsSchema), async (c) => {
    const { itemIds, categoryId, parentId } = c.req.valid('json');
    // Foreign keys ignore row level security, so items of other households have to be ruled out here.
    for (const itemId of itemIds) {
      if (!(await findShoppingItemById(itemId))) {
        return c.json({ error: m.error_item_not_found() }, 404);
      }
    }
    if (categoryId && !(await findShoppingCategory(categoryId))) {
      return c.json({ error: m.error_category_not_found() }, 404);
    }

    if (parentId !== undefined) {
      const error = await validateItemParent(itemIds, parentId, 'parentId');
      if (error) {
        return c.json({ success: false, error }, 400);
      }

      await assignParentToShoppingItems(itemIds, parentId);
    }

    // Done after the parent, so items that became regular move on their own instead of with their former base item.
    if (categoryId && !parentId) {
      await assignCategoryToShoppingItems(itemIds, categoryId);
    }

    return c.json({ success: true });
  })
  .post('/dismissMergeCandidates', zValidator('json', itemActionSchema), async (c) => {
    const { itemIds } = c.req.valid('json');
    // Foreign keys ignore row level security, so items of other households have to be ruled out here.
    for (const itemId of itemIds) {
      if (!(await findShoppingItemById(itemId))) {
        return c.json({ error: m.error_item_not_found() }, 404);
      }
    }

    await dismissShoppingItemMergeCandidates(itemIds);

    return c.json({ success: true });
  })
  .post('/deactivateItems', zValidator('json', itemActionSchema), async (c) => {
    const action = c.req.valid('json');

    await deactivateShoppingItems(action.itemIds);

    return c.json({ success: true });
  })
  .post('/deleteItems', zValidator('json', itemActionSchema), async (c) => {
    const action = c.req.valid('json');

    await deleteShoppingItems(action.itemIds);

    return c.json({ success: true });
  })
  .post('/moveCategoryUp', zValidator('json', categoryActionSchema), async (c) => {
    const action = c.req.valid('json');

    await moveCategoryOrderUp(action.categoryId);

    return c.json({ success: true });
  })
  .post('/moveCategoryDown', zValidator('json', categoryActionSchema), async (c) => {
    const action = c.req.valid('json');

    await moveCategoryOrderDown(action.categoryId);

    return c.json({ success: true });
  })
  .post('/moveCategoryToStart', zValidator('json', categoryActionSchema), async (c) => {
    const action = c.req.valid('json');

    await moveCategoryOrderToStart(action.categoryId);

    return c.json({ success: true });
  })
  .post('/moveCategoryToEnd', zValidator('json', categoryActionSchema), async (c) => {
    const action = c.req.valid('json');

    await moveCategoryOrderToEnd(action.categoryId);

    return c.json({ success: true });
  })
  .get('/purchases', async (c) => {
    return c.json(await findAllPurchases())
  })
  .get('/activePurchase', async (c) => {
    const loggedInUser = c.get('loggedInUser');

    const categories = await findActiveItemsByCategory();

    const unstagedItemsByCategory = [];
    const stagedItemsForUser = [];
    const stagedItemsForOtherUsers = [];

    for (const category of categories) {
      const currentCategoryUnstaged = [];

      for (const item of category.shoppingItems) {
        if (!item.stagedPurchase) {
          currentCategoryUnstaged.push(item);
        } else if (item.stagedPurchase.userId === loggedInUser.id) {
          stagedItemsForUser.push(item);
        } else {
          stagedItemsForOtherUsers.push(item);
        }
      }

      if (currentCategoryUnstaged.length > 0) {
        unstagedItemsByCategory.push({
          id: category.id,
          name: category.name,
          shoppingItems: currentCategoryUnstaged
        });
      }
    }

    return c.json({
      unstagedItemsByCategory,
      stagedItemsForUser,
      stagedItemsForOtherUsers
    });
  })
  .post('/stagePurchaseItem', zValidator('json', stagingItemSchema), async (c) => {
    const data = c.req.valid('json');
    const loggedInUser = c.get('loggedInUser');

    await stagePurchaseItem(data.itemId, loggedInUser.id);

    return c.json({ success: true });
  })
  .post('/unstagePurchaseItem', zValidator('json', stagingItemSchema), async (c) => {
    const data = c.req.valid('json');
    const loggedInUser = c.get('loggedInUser');

    await unstagePurchaseItem(data.itemId, loggedInUser.id);

    return c.json({ success: true });
  })
  .post('/commitPurchase', async (c) => {
    const loggedInUser = c.get('loggedInUser');

    const purchase = await createShoppingPurchase(loggedInUser.id);
    // Nobody else to notify in the single person local app.
    if (purchase && !isLocalRuntime()) {
      await addNotification('purchase_made', loggedInUser.id, purchase.itemNames.join(', '));
    }

    return c.json({ success: true, purchaseId: purchase?.purchaseId ?? null });
  })
;

export default shoppingRouter;
