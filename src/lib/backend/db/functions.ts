import { encodeBase32LowerCase, encodeHexLowerCase } from '@oslojs/encoding';
import {
  and,
  asc,
  count,
  desc,
  eq,
  getTableColumns,
  gt,
  gte,
  inArray,
  isNull,
  lt,
  max,
  min,
  ne,
  not,
  notExists,
  notInArray,
  or,
  type SQL,
  sql,
  sum
} from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import { lte } from 'drizzle-orm/sql/expressions/conditions';
import type { UserPayload } from '$lib/backend/api/user';
import { hashPassword, verifyPassword } from '$lib/backend/db/crypto';
import * as table from '$lib/backend/db/schema';
import {
  type Notification,
  type PublicUser,
  type Session,
  shoppingCategory,
  type ShoppingCategory,
  type ShoppingCategoryWithRelation,
  type ShoppingItem,
  shoppingItem,
  stagedShoppingPurchaseItem,
  type Task,
  type TaskWithRelation,
  type User
} from '$lib/backend/db/schema';
import { getAdminTx, getTx } from '$lib/context';
import type { Locale } from '$lib/paraglide/runtime.js';
import type { BalanceEntryType } from '$lib/utils/balanceHelper';
import { SystemStoreKey } from '$lib/utils/systemStoreHelper';
import { Assignment, TaskType, type Weekday } from '$lib/utils/taskHelper';
import { Admin } from '$lib/utils/userHelper';

// Relation config for users that end up in a response. The password hash never leaves the backend.
const withoutPassword = { columns: { password: false } } as const;

// ------- SYSTEM STORE -------
export const getCachedRemoteVersion = async () => {
  const db = getTx();

  const fourHoursAgo = new Date(Date.now() - 4 * 60 * 60 * 1000);

  const remoteVersion = await db.query.systemStore.findFirst({
    where: and(
      eq(table.systemStore.key, SystemStoreKey.RemoteVersion),
      gt(table.systemStore.createdAt, fourHoursAgo)
    )
  });

  return remoteVersion?.value;
};

export const setCachedRemoteVersion = async (version: string) => {
  const db = getTx();

  await db.delete(table.systemStore).where(eq(table.systemStore.key, SystemStoreKey.RemoteVersion)).execute();
  await db.insert(table.systemStore).values({ key: SystemStoreKey.RemoteVersion, value: version }).execute();
};

// ------- HOUSEHOLD -------
export const addHousehold = async (name: string): Promise<string> => {
  const db = getTx();

  const householdId = generateUUID();

  await db.insert(table.household).values({ id: householdId, name }).execute();

  return householdId;
};

export const updateHousehold = async (id: string, name: string) => {
  const db = getTx();

  await db.update(table.household).set({ name }).where(eq(table.household.id, id)).execute();
};

export const isHouseholdSetupCompleted = async (id: string) => {
  const db = getTx();

  const household = await db.query.household.findFirst({
    columns: { setupCompleted: true },
    where: eq(table.household.id, id)
  });

  return household?.setupCompleted ?? false;
};

export const completeHouseholdSetup = async (id: string) => {
  const db = getTx();

  await db.update(table.household).set({ setupCompleted: true }).where(eq(table.household.id, id)).execute();
};

// Marks the setup of every household as completed, regardless of RLS.
export const completeAllHouseholdSetups = async () => {
  const tx = await getAdminTx();

  await tx.update(table.household).set({ setupCompleted: true }).execute();
};

// Counts all households, regardless of RLS.
export const countAllHouseholds = async () => {
  const tx = await getAdminTx();

  return (await tx.select({ count: count() }).from(table.household).execute())[0].count;
};

export const findHousehold = async (id: string) => {
  const db = getTx();

  return db.query.household.findFirst({
    with: {
      users: withoutPassword
    },
    where: eq(table.household.id, id)
  }).execute();
};

export const findAllHouseholds = async () => {
  const db = getTx();

  return db.query.household.findMany({
    with: {
      users: withoutPassword
    }
  }).execute();
};

// ------- USER -------
export const findUser = async (userId: string): Promise<PublicUser | undefined> => {
  const db = getTx();

  return db.query.user.findFirst({
    ...withoutPassword,
    where: eq(table.user.id, userId)
  }).execute();
};

export const findAllUsers = async (): Promise<User[]> => {
  const db = getTx();

  return db.select().from(table.user).execute();
};

// The local app logs in without credentials. Prefer the server admin, since an imported database might contain more
// users.
export const findLocalUser = async (): Promise<User | undefined> => {
  const db = getTx();

  const result = await db.select()
    .from(table.user)
    .orderBy(desc(eq(table.user.admin, Admin.Server)), asc(table.user.username))
    .limit(1);

  return result.at(0);
};

export const findHouseholdUsers = async (householdId: string): Promise<PublicUser[]> => {
  const db = getTx();

  return db.query.user.findMany({
    ...withoutPassword,
    where: eq(table.user.householdId, householdId)
  }).execute();
};

export const addUser = async (username: string, password: string, householdId: string, admin: Admin): Promise<string> => {
  const db = getTx();

  const userId = generateUUID();

  let insertValue: {
    id: string,
    username: string,
    password: string,
    admin: Admin,
    householdId?: string
  } = {
    id: userId,
    username,
    password: await hashPassword(password),
    admin
  };
  if (householdId) {
    insertValue = { ...insertValue, householdId };
  }
  await db.insert(table.user).values(insertValue).execute();

  return userId;
};

export const updateUser = async (userId: string, username: string, password: string | undefined, admin: Admin): Promise<void> => {
  const db = getTx();

  let update: { username: string, password?: string, admin: Admin } = {
    username,
    admin
  };
  if (password) {
    update = { ...update, password: await hashPassword(password) };
  }

  await db.update(table.user).set(update).where(eq(table.user.id, userId)).execute();
};

export const isUsernameTaken = async (username: string, householdId: string, updatedUserId: string | null) => {
  const db = getTx();

  const user = await db.query.user
    .findFirst({
      where: and(
        eq(table.user.username, username),
        eq(table.user.householdId, householdId)
      )
    })
    .execute();

  if (!user) {
    return false;
  }

  if (!updatedUserId) {
    return true;
  }

  return user.id !== updatedUserId;
};

export const findAndVerifyUser = async (username: string, password: string, householdName: string): Promise<User | undefined> => {
  const db = getTx();

  const user = (
    await db.select(getTableColumns(table.user))
      .from(table.user)
      .innerJoin(table.household, eq(table.user.householdId, table.household.id))
      .where(and(
        eq(table.user.username, username),
        eq(table.household.name, householdName)
      ))
  ).at(0);

  if (!user) {
    return undefined;
  }

  if (await verifyPassword(password, user.password)) {
    return user;
  }

  return undefined;
};

/**
 * Asserts that the logged-in-user is authorized to run the given update payload.
 */
export const assertLoggedInUserAuthorizedUpdate = async (loggedInUser: PublicUser, userUpdatePayload: UserPayload) => {
  // Server admins can do anything.
  if (loggedInUser.admin === Admin.Server) {
    return true;
  }

  // A non-admin can do no updates.
  if (loggedInUser.admin === Admin.None) {
    return false;
  }

  // The user is a household admin, meaning updates are only allowed for matching household users.
  if (loggedInUser.householdId !== userUpdatePayload.householdId) {
    return false;
  }

  // Cannot promote to server admin status.
  if (userUpdatePayload.admin === Admin.Server) {
    return false;
  }

  // Nothing to check, if the user doesn't exist yet.
  if (!userUpdatePayload.id) {
    return true;
  }

  const dbUser = await findUser(userUpdatePayload.id) as PublicUser;

  // The existing user admin status cannot be on a higher level than the logged-in-user.
  return dbUser.admin !== Admin.Server;
};

/**
 * Asserts that there will be at least one server admin after the payload is applied. Also asserts that the household
 * the user belongs to will have at least one household admin.
 */
export const assertPermissibleAdminUpdate = async (user: UserPayload) => {
  // A new user payload cannot produce a state without admins.
  if (!user.id) {
    return true;
  }

  // If the payload is a server admin, we know that the update is not creating a situation where no admins are present.
  if (user.admin === Admin.Server) {
    return true;
  }

  const db = getTx();

  const serverAdmins = await db.select()
    .from(table.user)
    .where(eq(table.user.admin, Admin.Server))
    .execute();

  // Only one server admin exists and the payload would remove that last admin.
  if (serverAdmins.length === 1 && serverAdmins.at(0)!.id === user.id) {
    return false;
  }

  // At this point we know that server admins are covered. So if the new user state is household admin,
  // we know that the payload didn't remove the last household admin.
  if (user.admin === Admin.Household) {
    return true;
  }

  // Looking for admins that are in the same household as the user payload.
  const householdAdmins = await db.select()
    .from(table.user)
    .where(
      and(
        eq(table.user.householdId, user.householdId),
        inArray(table.user.admin, [Admin.Server, Admin.Household])
      )
    )
    .execute();

  // Permissible, if there is more than one admin or if that single existing admin is not the user of the payload.
  return householdAdmins.length > 1 || householdAdmins.at(0)!.id !== user.id;
};

export const assertMatchingHousehold = async (userIds: string[]): Promise<boolean> => {
  const db = getTx();

  const householdIds = await db.selectDistinct({ householdId: table.user.householdId })
    .from(table.user)
    .where(inArray(table.user.id, userIds))
    .execute();

  return householdIds.length === 1;
};

export const updateDefaultDistribution = async (
  distributions: { userId: string; percent: number }[]
): Promise<void> => {
  const db = getTx();

  for (const distribution of distributions) {
    await db
      .update(table.user)
      .set({ defaultDistribution: distribution.percent })
      .where(eq(table.user.id, distribution.userId))
      .execute();
  }
};

export const dismissHelpDisclaimer = async (userId: string) => {
  const db = getTx();

  await db
    .update(table.user)
    .set({ helpDisclaimerDismissed: true })
    .where(eq(table.user.id, userId))
    .execute();
};

// ------- SESSION -------
export const createSession = async (userId: string) => {
  const db = getTx();

  const sessionToken = encodeHexLowerCase(crypto.getRandomValues(new Uint8Array(32)));

  const daysToKeepAlive = 10;
  const secondsToKeepAlive = 60 * 60 * 24 * daysToKeepAlive;
  const expiresAt = new Date(Date.now() + secondsToKeepAlive * 1000);

  const session = {
    id: sessionToken,
    userId,
    expiresAt
  };
  await db.insert(table.session).values(session);

  return session;
};

export const findSession = async (sessionToken: string): Promise<Session | undefined> => {
  const db = getTx();

  const result = await db.select()
    .from(table.session)
    .where(and(
      eq(table.session.id, sessionToken),
      gt(table.session.expiresAt, new Date())
    ));

  return result.at(0);
};

export const deleteSession = async (sessionToken: string) => {
  const db = getTx();

  await db.delete(table.session).where(eq(table.session.id, sessionToken)).execute();
};

// ------- SHOPPING CATEGORY -------
export const findShoppingCategory = async (categoryId: string) => {
  const db = getTx();

  return db.query.shoppingCategory.findFirst({
    with: {
      shoppingItems: {
        orderBy: [asc(shoppingItem.priority)]
      }
    },
    where: eq(table.shoppingCategory.id, categoryId)
  }).execute();
};

export const findAllShoppingCategories = async (): Promise<ShoppingCategoryWithRelation[]> => {
  const db = getTx();

  return db.query.shoppingCategory.findMany({
    with: {
      shoppingItems: {
        with: {
          stagedPurchase: {}
        },
        orderBy: [asc(shoppingItem.priority)]
      }
    },
    orderBy: [asc(shoppingCategory.priority)]
  }).execute();
};

export const findActiveItemsByCategory = async (): Promise<ShoppingCategoryWithRelation[]> => {
  const db = getTx();

  return db.query.shoppingCategory.findMany({
    // only return categories with at least one active item
    where: (category, { exists }) =>
      exists(
        db.select()
          .from(shoppingItem)
          .where(
            and(
              eq(shoppingItem.categoryId, category.id),
              eq(shoppingItem.active, true)
            )
          )
      ),
    // populate the category with its active items
    with: {
      shoppingItems: {
        with: {
          stagedPurchase: {}
        },
        where: eq(shoppingItem.active, true),
        orderBy: [asc(shoppingItem.priority)]
      }
    },
    orderBy: [asc(shoppingCategory.priority)]
  }).execute();
};

export const updateShoppingCategory = async (categoryId: string, name: string): Promise<void> => {
  const db = getTx();

  await db.update(table.shoppingCategory).set({ name: name }).where(eq(table.shoppingCategory.id, categoryId)).execute();
};

export const addShoppingCategory = async (name: string): Promise<void> => {
  const db = getTx();

  // Look for the current maximum priority. If none exists, we use -1 as the fallback.
  const currentMaxPriority = (
    await db
      .select({ value: max(table.shoppingCategory.priority) })
      .from(table.shoppingCategory)
  ).at(0)?.value ?? -1;
  // Increment the current maximum to use as the next one.
  const nextPriority = currentMaxPriority + 1;

  await db.insert(table.shoppingCategory).values({
    id: generateUUID(),
    name: name,
    priority: nextPriority
  });
};

// Creates the given categories for a household in the given order. The household is passed explicitly, since this
// runs during initiation, before any household context exists.
export const addDefaultShoppingCategories = async (householdId: string, names: string[]): Promise<void> => {
  if (names.length === 0) {
    return;
  }

  const db = getTx();

  await db.insert(table.shoppingCategory).values(
    names.map((name, index) => ({ id: generateUUID(), householdId, name, priority: index }))
  );
};

export const deleteCategory = async (categoryId: string): Promise<void> => {
  const db = getTx();

  await db.delete(table.shoppingCategory).where(eq(table.shoppingCategory.id, categoryId)).execute();
};

export const moveCategoryOrderUp = async (categoryId: string) => {
  const db = getTx();

  const category = await findShoppingCategory(categoryId);
  if (!category) {
    throw new Error('Trying to move a non-existent category');
  }

  const [categoryAbove] = await db
    .select()
    .from(table.shoppingCategory)
    .where(lt(table.shoppingCategory.priority, category.priority))
    .orderBy(desc(table.shoppingCategory.priority))
    .limit(1);

  await executePrioritySwap(categoryAbove, category);
};

export const moveCategoryOrderDown = async (categoryId: string) => {
  const db = getTx();

  const category = await findShoppingCategory(categoryId);
  if (!category) {
    throw new Error('Trying to move a non-existent category');
  }

  const [categoryBelow] = await db
    .select()
    .from(table.shoppingCategory)
    .where(gt(table.shoppingCategory.priority, category.priority))
    .orderBy(asc(table.shoppingCategory.priority))
    .limit(1);

  await executePrioritySwap(category, categoryBelow);
};

// Moves the category past all others by giving it a priority beyond the current extreme, which the caller selects as
// an aggregate over the priorities. Priorities only need to be ordered, so they may become negative.
const moveCategoryOrderBeyond = async (categoryId: string, extreme: SQL<number | null>, step: -1 | 1) => {
  const db = getTx();

  const category = await findShoppingCategory(categoryId);
  if (!category) {
    throw new Error('Trying to move a non-existent category');
  }

  const [{ value }] = await db.select({ value: extreme }).from(table.shoppingCategory);
  if (value === null || value === category.priority) {
    return;
  }

  await db.update(table.shoppingCategory)
    .set({ priority: value + step })
    .where(eq(table.shoppingCategory.id, categoryId));
};

export const moveCategoryOrderToStart = (categoryId: string) =>
  moveCategoryOrderBeyond(categoryId, min(table.shoppingCategory.priority), -1);

export const moveCategoryOrderToEnd = (categoryId: string) =>
  moveCategoryOrderBeyond(categoryId, max(table.shoppingCategory.priority), 1);

async function executePrioritySwap(
  categoryAbove: ShoppingCategory,
  categoryBelow: ShoppingCategory
) {
  const db = getTx();

  await db.update(table.shoppingCategory)
    .set({ priority: categoryAbove.priority })
    .where(eq(table.shoppingCategory.id, categoryBelow.id));

  await db.update(table.shoppingCategory)
    .set({ priority: categoryBelow.priority })
    .where(eq(table.shoppingCategory.id, categoryAbove.id));
}

// ------- SHOPPING ITEM -------
export const findShoppingItem = async (name: string): Promise<ShoppingItem | undefined> => {
  const db = getTx();

  return (await db.select()
      .from(table.shoppingItem)
      .where(eq(lower(table.shoppingItem.name), name.toLowerCase()))
  ).at(0);
};

// Text search configurations, whose stemmers reduce words to their stem, e.g. "Tomaten" to "tomat".
const textSearchConfigs: Record<Locale, string> = {
  de: 'german',
  en: 'english'
};

// Minimum trigram similarity for a name to count as a typo of an existing item. Lower values start matching different
// items, especially compound words like "Milch" and "Milchreis" (0.45) or short words like "Reis" and "Eis" (0.29).
const similarNameThreshold = 0.5;

const normalized = (value: SQL | AnyPgColumn | string) => sql`unaccent(lower(${value}))`;

// Reduces a name to its word stems, e.g. "Tomaten" to "tomat". Empty for names without stems, like numbers.
const stemsOf = (locale: Locale, value: SQL | AnyPgColumn | string) =>
  sql`array_to_string(tsvector_to_array(to_tsvector(${textSearchConfigs[locale]}::regconfig, ${normalized(value)})), ' ')`;

/**
 * Finds the existing item each of the given names most likely refers to. A name matches, if it is one of the item's
 * synonyms, has the same stems (plurals and inflections) as the item or one of its synonyms, or is similar enough to the
 * item's name to be a typo. Case and accents are ignored. Names that exist exactly or resemble nothing are mapped to
 * null.
 */
export const findSimilarShoppingItems = async (names: string[], locale: Locale) => {
  const db = getTx();

  const stems = (value: SQL | AnyPgColumn | string) => stemsOf(locale, value);

  const result: Record<string, ShoppingItem | null> = {};
  for (const name of names) {
    const exactMatch = await findShoppingItem(name);
    if (exactMatch) {
      result[name] = null;
      continue;
    }

    const synonym = sql.raw('synonym');
    const synonymMatch = sql<boolean>`EXISTS (
      SELECT 1 FROM unnest(${table.shoppingItem.synonyms}) AS ${synonym}
      WHERE ${normalized(synonym)} = ${normalized(name)} OR (${stems(synonym)} = ${stems(name)} AND ${stems(name)} <> '')
    )`;
    const sameStems = sql<boolean>`${stems(table.shoppingItem.name)} = ${stems(name)} AND ${stems(name)} <> ''`;
    const similarity = sql<number>`similarity(${normalized(table.shoppingItem.name)}, ${normalized(name)})`;

    result[name] = (await db.select()
        .from(table.shoppingItem)
        .where(or(synonymMatch, sameStems, gte(similarity, similarNameThreshold)))
        .orderBy(desc(synonymMatch), desc(sameStems), desc(similarity))
        .limit(1)
    ).at(0) ?? null;
  }

  return result;
};

/**
 * Finds the first synonym that is already the name or a synonym of another item. Such a synonym would be ambiguous or
 * never be applied, since existing names aren't corrected. The excluded items are the ones the synonyms are meant for.
 */
export const findTakenSynonym = async (excludedItemIds: string[], synonyms: string[]) => {
  const db = getTx();

  for (const synonym of synonyms) {
    const item = (await db.select({ name: table.shoppingItem.name })
        .from(table.shoppingItem)
        .where(and(
          excludedItemIds.length > 0 ? notInArray(table.shoppingItem.id, excludedItemIds) : undefined,
          or(eq(normalized(table.shoppingItem.name), normalized(synonym)), hasSynonym(synonym))
        ))
        .limit(1)
    ).at(0);

    if (item) {
      return { synonym, item: item.name };
    }
  }

  return null;
};

// Matches items that have the given name as a synonym, ignoring case and accents.
const hasSynonym = (name: string) => {
  const synonym = sql.raw('synonym');

  return sql<boolean>`EXISTS (
    SELECT 1 FROM unnest(${table.shoppingItem.synonyms}) AS ${synonym} WHERE ${normalized(synonym)} = ${normalized(name)}
  )`;
};

/**
 * Finds the item that has the given name as a synonym. Item names and synonyms are unique together, so a new item or a
 * renamed one must not take the name.
 */
export const findShoppingItemWithSynonym = async (name: string, excludedItemIds: string[] = []) => {
  const db = getTx();

  return (await db.select()
      .from(table.shoppingItem)
      .where(and(
        excludedItemIds.length > 0 ? notInArray(table.shoppingItem.id, excludedItemIds) : undefined,
        hasSynonym(name)
      ))
      .limit(1)
  ).at(0);
};

export const findShoppingItemById = async (itemId: string) => {
  const db = getTx();

  return db.query.shoppingItem.findFirst({ where: eq(table.shoppingItem.id, itemId) }).execute();
};

// The item including its variants, sorted by name.
export const findShoppingItemWithVariants = async (itemId: string) => {
  const db = getTx();

  return db.query.shoppingItem.findFirst({
    with: {
      children: {
        orderBy: [asc(table.shoppingItem.name)]
      }
    },
    where: eq(table.shoppingItem.id, itemId)
  }).execute();
};

export const findShoppingItemVariants = async (itemId: string): Promise<ShoppingItem[]> => {
  const db = getTx();

  return db.select()
    .from(table.shoppingItem)
    .where(eq(table.shoppingItem.parentId, itemId))
    .orderBy(asc(table.shoppingItem.name));
};

// The variants of all given items in one go, e.g. to check which of them are base items.
export const findVariantsOfShoppingItems = async (itemIds: string[]): Promise<ShoppingItem[]> => {
  const db = getTx();

  if (itemIds.length === 0) {
    return [];
  }

  return db.select()
    .from(table.shoppingItem)
    .where(inArray(table.shoppingItem.parentId, itemIds));
};

// Base items that can't be put on the shopping list themselves, so one of their variants has to be picked. Without
// variants, the selectable flag has no effect.
const requiresVariant = sql<boolean>`(NOT ${table.shoppingItem.selectable} AND EXISTS (
  SELECT 1 FROM ${table.shoppingItem} AS variant WHERE variant.parent_id = ${table.shoppingItem.id}
))`;

// New items are only defined here, so they don't end up on the shopping list right away.
export const createShoppingItem = async (
  categoryId: string,
  name: string,
  synonyms: string[],
  parentId: string | null
): Promise<void> => {
  const db = getTx();

  await db.insert(table.shoppingItem).values({
    id: generateUUID(),
    categoryId,
    name,
    synonyms,
    parentId,
    priority: await nextShoppingItemPriority(categoryId),
    active: false
  });
};

export const updateShoppingItem = async (
  itemId: string,
  item: { name: string, synonyms: string[], parentId: string | null, selectable: boolean }
): Promise<void> => {
  const db = getTx();

  const { parentId, ...fields } = item;
  await db.update(table.shoppingItem).set(fields).where(eq(table.shoppingItem.id, itemId)).execute();
  await assignParentToShoppingItems([itemId], parentId);
};

// Turns the given items into variants of the parent, which moves them into its category. With null, they become regular
// items again and stay in their category.
export const assignParentToShoppingItems = async (itemIds: string[], parentId: string | null): Promise<void> => {
  const db = getTx();

  if (itemIds.length === 0) {
    return;
  }

  const parent = parentId ? await findShoppingItemById(parentId) : undefined;
  await db.update(table.shoppingItem)
    .set(parent ? { parentId, categoryId: parent.categoryId } : { parentId })
    .where(inArray(table.shoppingItem.id, itemIds))
    .execute();
};

/**
 * Finds groups of items that most likely mean the same, by the same rules findSimilarShoppingItems() corrects names
 * with: same stems, similar enough to be a typo, or the same stems as one of the other item's synonyms. Items are grouped
 * transitively, pairs marked as different via dismissShoppingItemMergeCandidates() aren't matched.
 */
export const findShoppingItemMergeCandidates = async (locale: Locale): Promise<ShoppingItem[][]> => {
  const db = getTx();

  // Both sides of the self join are the same CTE, since the stems are calculated once per item that way.
  const stemmedItems = (name: string) => db.$with(name).as(db.select({
    id: table.shoppingItem.id,
    normalizedName: sql<string>`${normalized(table.shoppingItem.name)}`.as('normalized_name'),
    stems: sql<string>`${stemsOf(locale, table.shoppingItem.name)}`.as('stems'),
    synonymStems: sql<string[]>`ARRAY(
      SELECT ${stemsOf(locale, sql.raw('synonym'))} FROM unnest(${table.shoppingItem.synonyms}) AS synonym
    )`.as('synonym_stems')
  }).from(table.shoppingItem));
  const a = stemmedItems('a');
  const b = stemmedItems('b');
  // Drizzle leaves CTE columns unqualified in sql templates, which is ambiguous in a self join.
  const column = (cte: typeof a, name: string) => sql`${sql.identifier(cte._.alias)}.${sql.identifier(name)}`;
  const [aId, bId] = [column(a, 'id'), column(b, 'id')];
  const [aStems, bStems] = [column(a, 'stems'), column(b, 'stems')];
  const distinction = table.shoppingItemDistinction;

  const pairs = await db.with(a, b)
    .select({ id: sql<string>`${aId}`, otherId: sql<string>`${bId}` })
    .from(a)
    .innerJoin(b, sql`${aId} < ${bId}`)
    .where(and(
      or(
        sql`${aStems} = ${bStems} AND ${aStems} <> ''`,
        sql`similarity(${column(a, 'normalized_name')}, ${column(b, 'normalized_name')}) >= ${similarNameThreshold}`,
        sql`${aStems} <> '' AND ${aStems} = ANY(${column(b, 'synonym_stems')})`,
        sql`${bStems} <> '' AND ${bStems} = ANY(${column(a, 'synonym_stems')})`
      ),
      notExists(db.select().from(distinction).where(or(
        sql`${distinction.itemId} = ${aId} AND ${distinction.otherItemId} = ${bId}`,
        sql`${distinction.itemId} = ${bId} AND ${distinction.otherItemId} = ${aId}`
      )))
    ));

  // Union find, so "Tomate", "Tomaten" and "Tomatte" end up in one group, even if not every pair matches directly.
  const parents = new Map<string, string>();
  const root = (id: string): string => {
    const parent = parents.get(id) ?? id;
    return parent === id ? id : root(parent);
  };
  for (const pair of pairs) {
    parents.set(root(pair.otherId), root(pair.id));
  }

  const itemIds = [...new Set(pairs.flatMap((pair) => [pair.id, pair.otherId]))];
  if (itemIds.length === 0) {
    return [];
  }

  const items = await db.select()
    .from(table.shoppingItem)
    .where(inArray(table.shoppingItem.id, itemIds))
    .orderBy(asc(table.shoppingItem.name));

  const groups = new Map<string, ShoppingItem[]>();
  for (const item of items) {
    const group = groups.get(root(item.id)) ?? [];
    group.push(item);
    groups.set(root(item.id), group);
  }

  return [...groups.values()].sort((first, second) => first[0].name.localeCompare(second[0].name));
};

// Marks all given items as different from each other, so they aren't suggested for a merge again.
export const dismissShoppingItemMergeCandidates = async (itemIds: string[]): Promise<void> => {
  const db = getTx();

  const pairs = itemIds.flatMap((itemId, index) => itemIds.slice(index + 1).map((otherItemId) => ({ itemId, otherItemId })));
  if (pairs.length > 0) {
    await db.insert(table.shoppingItemDistinction).values(pairs).onConflictDoNothing();
  }
};

/**
 * Merges the other items into the main item, which gets the given name and synonyms. Their purchases are moved over, so
 * the purchase history and stats stay complete. A purchase that contained several of the items counts once. The other
 * items are deleted afterward.
 */
export const mergeShoppingItems = async (
  mainItemId: string,
  otherItemIds: string[],
  item: { name: string, synonyms: string[], categoryId: string }
) => {
  const db = getTx();

  const items = await db.select().from(table.shoppingItem)
    .where(inArray(table.shoppingItem.id, [mainItemId, ...otherItemIds]));
  const mainItem = items.find((item) => item.id === mainItemId)!;
  const otherItems = otherItemIds.map((itemId) => items.find((item) => item.id === itemId)!);

  const purchaseIds = await db.selectDistinct({ purchaseId: table.shoppingPurchaseItem.purchaseId })
    .from(table.shoppingPurchaseItem)
    .where(inArray(table.shoppingPurchaseItem.itemId, otherItemIds));
  if (purchaseIds.length > 0) {
    await db.insert(table.shoppingPurchaseItem)
      .values(purchaseIds.map(({ purchaseId }) => ({ purchaseId, itemId: mainItemId })))
      .onConflictDoNothing();
  }

  // An item staged in the current purchase stays staged, so the user doesn't lose track of it in the shop.
  const stagedItems = await db.select().from(table.stagedShoppingPurchaseItem)
    .where(inArray(table.stagedShoppingPurchaseItem.itemId, [mainItemId, ...otherItemIds]));
  if (stagedItems.length > 0 && !stagedItems.some((staged) => staged.itemId === mainItemId)) {
    await db.update(table.stagedShoppingPurchaseItem)
      .set({ itemId: mainItemId })
      .where(eq(table.stagedShoppingPurchaseItem.itemId, stagedItems[0].itemId));
  }

  // Variants of the other items become variants of the main item.
  await db.update(table.shoppingItem)
    .set({ parentId: mainItemId })
    .where(and(inArray(table.shoppingItem.parentId, otherItemIds), ne(table.shoppingItem.id, mainItemId)));

  // Everything else of the other items goes with them, the purchases have been moved already.
  await db.delete(table.shoppingPurchaseItem).where(inArray(table.shoppingPurchaseItem.itemId, otherItemIds));
  await db.delete(table.shoppingItem).where(inArray(table.shoppingItem.id, otherItemIds));

  // The item stays on the shopping list, if any of the merged items was on it. Their amounts are kept side by side.
  const activeItems = [mainItem, ...otherItems].filter((other) => other.active);

  await db.update(table.shoppingItem).set({
    name: item.name,
    synonyms: item.synonyms,
    categoryId: item.categoryId,
    // A variant merged with its own base item takes the base item's place.
    parentId: mainItem.parentId && otherItemIds.includes(mainItem.parentId) ? null : mainItem.parentId,
    priority: item.categoryId === mainItem.categoryId
      ? mainItem.priority
      : await nextShoppingItemPriority(item.categoryId),
    active: activeItems.length > 0,
    amount: activeItems.map((other) => other.amount).filter((amount) => amount.length > 0).join(', ')
  }).where(eq(table.shoppingItem.id, mainItemId));

  // The chosen category applies to the whole group the merged item belongs to.
  await assignCategoryToShoppingItems([mainItemId], item.categoryId);

  await updateShoppingItemStats([mainItemId]);
};

export const reactivateShoppingItem = async (itemId: string, amount: string | undefined): Promise<void> => {
  const db = getTx();

  await db.update(table.shoppingItem).set({
    active: true,
    amount: amount
  }).where(eq(table.shoppingItem.id, itemId)).execute();
};

export const deleteShoppingItems = async (itemIds: string[]): Promise<void> => {
  const db = getTx();

  if (itemIds.length > 0) {
    await db.delete(table.shoppingPurchaseItem).where(inArray(table.shoppingPurchaseItem.itemId, itemIds));
    await db.delete(table.shoppingItem).where(inArray(table.shoppingItem.id, itemIds));
  }
};

export const deactivateShoppingItems = async (itemIds: string[]): Promise<void> => {
  const db = getTx();

  if (itemIds.length > 0) {
    await db.update(table.shoppingItem)
      .set({ active: false })
      .where(inArray(table.shoppingItem.id, itemIds))
      .execute();
  }
};

export const addShoppingItem = async (categoryId: string, name: string, amount: string | undefined): Promise<void> => {
  const db = getTx();

  // If we have a matching inactive item, we just make it active again.
  const existingItemId = (await db.select({ id: table.shoppingItem.id })
      .from(table.shoppingItem)
      .where(and(
        eq(table.shoppingItem.categoryId, categoryId),
        eq(table.shoppingItem.name, name),
        eq(table.shoppingItem.active, false)
      ))
  ).at(0)?.id;
  if (existingItemId) {
    await db.update(table.shoppingItem).set({
      active: true,
      amount: amount
    }).where(eq(table.shoppingItem.id, existingItemId)).execute();

    return;
  }

  // Otherwise we add a new item at the end of the list.
  await db.insert(table.shoppingItem).values({
    id: generateUUID(),
    categoryId: categoryId,
    name: name,
    amount: amount,
    priority: await nextShoppingItemPriority(categoryId),
    active: true
  });
};

// The priority that puts an item at the end of the category.
const nextShoppingItemPriority = async (categoryId: string) => {
  const db = getTx();

  const currentMaxPriority = (
    await db
      .select({ value: max(table.shoppingItem.priority) })
      .from(table.shoppingItem)
      .where(eq(table.shoppingItem.categoryId, categoryId))
  ).at(0);

  return typeof currentMaxPriority?.value === 'number' ? currentMaxPriority.value + 1 : 0;
};

// Base items and their variants share a category, so moving any of them moves the whole group.
export const assignCategoryToShoppingItems = async (itemIds: string[], categoryId: string) => {
  const db = getTx();

  if (itemIds.length === 0) {
    return;
  }

  const items = await db.select({ id: table.shoppingItem.id, parentId: table.shoppingItem.parentId })
    .from(table.shoppingItem)
    .where(inArray(table.shoppingItem.id, itemIds));
  const baseItemIds = [...new Set(items.map((item) => item.parentId ?? item.id))];

  await db.update(table.shoppingItem)
    .set({
      categoryId: categoryId
    })
    .where(or(
      inArray(table.shoppingItem.id, baseItemIds),
      inArray(table.shoppingItem.parentId, baseItemIds)
    )).execute();
};

export const countActiveShoppingItems = async () => {
  const db = getTx();

  return (await db.select({ count: count(table.shoppingItem.id) })
      .from(table.shoppingItem)
      .where(eq(table.shoppingItem.active, true))
      .execute()
  ).at(0)?.count ?? 0;
};

export const findAllShoppingItems = async () => {
  const db = getTx();

  return db.query.shoppingItem.findMany().execute();
};

// Items bought often enough, that aren't on the list, ordered by how overdue they are: the time since the last purchase
// relative to the usual distance between purchases. 1 means due today, 2 means twice as long as usual.
export const getItemAddSuggestions = async (frequentlyBoughtThreshold: number = 8) => {
  const db = getTx();

  const overdueFactor = sql<number | null>`EXTRACT(EPOCH FROM (now() - ${table.shoppingItemStats.lastPurchaseDate}))
    / 86400 / NULLIF(${table.shoppingItemStats.medianDaysBetweenPurchases}, 0)`;

  return db.select({
    id: shoppingItem.id,
    name: shoppingItem.name,
    purchaseCount: table.shoppingItemStats.purchaseCount,
    lastPurchaseDate: table.shoppingItemStats.lastPurchaseDate,
    medianDaysBetweenPurchases: table.shoppingItemStats.medianDaysBetweenPurchases,
    overdueFactor: overdueFactor.as('overdue_factor')
  })
    .from(table.shoppingItemStats)
    .innerJoin(shoppingItem, eq(table.shoppingItemStats.itemId, shoppingItem.id))
    .where(and(
      // That has been bought at least X amount of times
      gte(table.shoppingItemStats.purchaseCount, frequentlyBoughtThreshold),
      // And isn't on the list already
      eq(shoppingItem.active, false),
      // And can be put on the list without picking a variant
      not(requiresVariant)
    ))
    .orderBy(sql`overdue_factor DESC NULLS LAST`);
};

// ------- SHOPPING ITEM STATS -------
// Recalculates the purchase stats of the items matching the filter. Works within the household of the current
// request, or across all households with an admin transaction.
const upsertShoppingItemStats = async (itemFilter?: SQL) => {
  const tx = getTx();

  // The days between each purchase of an item and the one before it.
  const gaps = tx.$with('gaps').as(
    tx.select({
      itemId: table.shoppingPurchaseItem.itemId,
      purchaseDate: table.shoppingPurchase.date,
      gapDays: sql<number | null>`EXTRACT(EPOCH FROM ${table.shoppingPurchase.date} - LAG(${table.shoppingPurchase.date})
        OVER (PARTITION BY ${table.shoppingPurchaseItem.itemId} ORDER BY ${table.shoppingPurchase.date})) / 86400`
        .as('gap_days')
    })
      .from(table.shoppingPurchaseItem)
      .innerJoin(table.shoppingPurchase, eq(table.shoppingPurchaseItem.purchaseId, table.shoppingPurchase.id))
  );

  // Null for a single purchase, since there is no distance yet.
  const medianGap = sql<number>`PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY ${gaps.gapDays})`;

  await tx.insert(table.shoppingItemStats).select(
    tx.with(gaps).select({
      itemId: shoppingItem.id,
      householdId: shoppingItem.householdId,
      purchaseCount: sql<number>`COUNT(${gaps.purchaseDate})::int`.as('purchase_count'),
      medianDaysBetweenPurchases: medianGap.as('median_days_between_purchases'),
      lastPurchaseDate: sql<Date>`MAX(${gaps.purchaseDate})`.as('last_purchase_date')
    })
      .from(shoppingItem)
      .innerJoin(gaps, eq(shoppingItem.id, gaps.itemId))
      .where(itemFilter)
      .groupBy(shoppingItem.id, shoppingItem.householdId)
  ).onConflictDoUpdate({
    target: table.shoppingItemStats.itemId,
    set: {
      purchaseCount: sql`excluded.purchase_count`,
      medianDaysBetweenPurchases: sql`excluded.median_days_between_purchases`,
      lastPurchaseDate: sql`excluded.last_purchase_date`
    }
  });
};

export const updateShoppingItemStats = async (itemIds: string[]) => {
  if (itemIds.length > 0) {
    await upsertShoppingItemStats(inArray(shoppingItem.id, itemIds));
  }
};

// Recalculates the stats of all items across all households, that were purchased after the given date. Without a
// date, all items are recalculated. Needs to run in a transaction context.
export const refreshShoppingItemStats = async (purchasedSince: Date | null) => {
  const tx = await getAdminTx();

  // Taken before the calculation, so purchases made in the meantime are picked up by the next run.
  const calculatedAt = new Date();

  await upsertShoppingItemStats(purchasedSince
    ? inArray(shoppingItem.id, tx.selectDistinct({ itemId: table.shoppingPurchaseItem.itemId })
      .from(table.shoppingPurchaseItem)
      .innerJoin(table.shoppingPurchase, eq(table.shoppingPurchaseItem.purchaseId, table.shoppingPurchase.id))
      .where(gt(table.shoppingPurchase.date, purchasedSince)))
    : undefined);

  await tx.delete(table.systemStore).where(eq(table.systemStore.key, SystemStoreKey.ItemStatsCalculatedAt));
  await tx.insert(table.systemStore).values({
    key: SystemStoreKey.ItemStatsCalculatedAt,
    value: calculatedAt.toISOString()
  });
};

// Null, if the stats have never been calculated.
export const getShoppingItemStatsCalculatedAt = async () => {
  const tx = await getAdminTx();

  const entry = await tx.query.systemStore.findFirst({
    where: eq(table.systemStore.key, SystemStoreKey.ItemStatsCalculatedAt)
  });

  return entry ? new Date(entry.value) : null;
};

// ------- SHOPPING PURCHASE -------
export const createShoppingPurchase = async (userId: string) => {
  const db = getTx();

  const stagedItems = (await findStagedPurchaseItemsByUser(userId))
    .map(stagedItem => stagedItem.itemId);
  if (stagedItems.length === 0) {
    return;
  }

  // Create a new purchase
  const purchaseId = generateUUID();
  await db.insert(table.shoppingPurchase)
    .values({
      id: purchaseId,
      date: new Date(),
      userId
    })
    .execute();

  // Create entries in the junction table
  const purchaseItemInserts = stagedItems.map((itemId) => ({
    purchaseId,
    itemId
  }));
  await db.insert(table.shoppingPurchaseItem).values(purchaseItemInserts);
  await updateShoppingItemStats(stagedItems);

  // Remove items from staging and deactivate them
  await db.delete(table.stagedShoppingPurchaseItem).where(inArray(stagedShoppingPurchaseItem.itemId, stagedItems));
  await deactivateShoppingItems(stagedItems);

  const purchasedItems = await db.select({ name: table.shoppingItem.name })
    .from(table.shoppingItem)
    .where(inArray(table.shoppingItem.id, stagedItems))
    .orderBy(asc(table.shoppingItem.name));

  return { purchaseId, itemNames: purchasedItems.map((item) => item.name) };
};

export const fetchLastPurchaseDate = async () => {
  const db = getTx();

  return (await db.select({ date: max(table.shoppingPurchase.date) })
      .from(table.shoppingPurchase)
      .execute()
  ).at(0)?.date?.toISOString() ?? null;
};

export const findAllPurchases = async () => {
  const db = getTx();

  return db.query.shoppingPurchase.findMany({
    with: {
      shoppingItems: {},
      user: withoutPassword,
      balanceEntry: {}
    },
    orderBy: [desc(table.shoppingPurchase.date)]
  }).execute();
};

export const stagePurchaseItem = async (itemId: string, userId: string) => {
  const db = getTx();
  const existingStagedItem = await db.query.stagedShoppingPurchaseItem.findFirst({
    where: eq(table.stagedShoppingPurchaseItem.itemId, itemId)
  }).execute();
  if (existingStagedItem) {
    return;
  }

  await db.insert(table.stagedShoppingPurchaseItem).values({ itemId, userId }).execute();
};

export const unstagePurchaseItem = async (itemId: string, userId: string) => {
  const db = getTx();
  await db.delete(table.stagedShoppingPurchaseItem).where(
    and(
      eq(table.stagedShoppingPurchaseItem.itemId, itemId),
      eq(table.stagedShoppingPurchaseItem.userId, userId)
    )
  ).execute();
};

export const findStagedPurchaseItemsByUser = async (userId: string) => {
  const db = getTx();

  return db.query.stagedShoppingPurchaseItem.findMany({
    where: eq(table.stagedShoppingPurchaseItem.userId, userId)
  }).execute();
};

// ------- BALANCE --------
export const addBalanceEntry = async (
  userId: string,
  type: BalanceEntryType,
  description: string | null,
  price: number,
  distributions: { userId: string, percent: number }[],
  purchaseId: string | null
): Promise<void> => {
  const db = getTx();

  const entryId = generateUUID();
  await db.insert(table.balanceEntry).values({
    id: entryId,
    userId,
    date: new Date(),
    type,
    description,
    price
  });

  if (purchaseId) {
    await db
      .update(table.shoppingPurchase)
      .set({ balanceEntryId: entryId })
      .where(eq(table.shoppingPurchase.id, purchaseId))
      .execute();
  }

  for (const distribution of distributions) {
    if (distribution.percent > 0) {
      await db.insert(table.balanceEntryDistribution).values({
        entryId,
        userId: distribution.userId,
        percent: distribution.percent
      });
    }
  }
};

export const updateBalanceEntry = async (
  entryId: string,
  userId: string,
  type: BalanceEntryType,
  description: string | null,
  price: number,
  distributions: { userId: string; percent: number }[]
): Promise<void> => {
  const db = getTx();

  await db
    .update(table.balanceEntry)
    .set({ type, description, userId, price })
    .where(eq(table.balanceEntry.id, entryId))
    .execute();

  await db
    .delete(table.balanceEntryDistribution)
    .where(eq(table.balanceEntryDistribution.entryId, entryId))
    .execute();
  for (const distribution of distributions) {
    if (distribution.percent > 0) {
      await db.insert(table.balanceEntryDistribution).values({
        entryId,
        userId: distribution.userId,
        percent: distribution.percent
      });
    }
  }
};

export const findBalanceEntry = async (entryId: string) => {
  const db = getTx();

  return db.query.balanceEntry
    .findFirst({
      with: {
        distributions: {}
      },
      where: eq(table.balanceEntry.id, entryId)
    })
    .execute();
};

export const findAllBalanceEntries = async () => {
  const db = getTx();

  return db.query.balanceEntry
    .findMany({
      with: {
        user: withoutPassword
      },
      orderBy: [desc(table.balanceEntry.date)]
    })
    .execute();
};

export const findBalanceEntriesSince = async (since: Date) => {
  const db = getTx();

  return db.query.balanceEntry
    .findMany({
      with: {
        user: withoutPassword
      },
      where: gte(table.balanceEntry.date, since),
      orderBy: [desc(table.balanceEntry.date)]
    })
    .execute();
};

/**
 * Sums up the prices per type for each period. A period starts at its boundary and ends at the next one, the last one
 * is open ended. Boundaries have to be ascending.
 */
export const sumBalanceEntriesByPeriod = async (boundaries: Date[]) => {
  const db = getTx();
  const periods: { type: BalanceEntryType, amount: number }[][] = [];

  for (const [index, start] of boundaries.entries()) {
    const end = boundaries[index + 1];
    const rows = await db
      .select({ type: table.balanceEntry.type, amount: sum(table.balanceEntry.price).mapWith(Number) })
      .from(table.balanceEntry)
      .where(and(gte(table.balanceEntry.date, start), end ? lt(table.balanceEntry.date, end) : undefined))
      .groupBy(table.balanceEntry.type);

    periods.push(rows);
  }

  return periods;
};

export type DebtResult = {
  creditor: PublicUser;
  debtorData: {
    debtor: PublicUser;
    amount: number;
  }[];
};

export async function calculateUserDebts(): Promise<DebtResult[]> {
  const db = getTx();

  const entries = await db.query.balanceEntry.findMany({
    with: {
      user: withoutPassword,
      distributions: { with: { user: withoutPassword } }
    }
  });

  const userRegistry = new Map<string, PublicUser>();
  const grossDebtMap: Record<string, Record<string, number>> = {};

  // Accumulate Gross Debts
  for (const entry of entries) {
    const creditorId = entry.userId;
    userRegistry.set(creditorId, entry.user);

    for (const distribution of entry.distributions) {
      if (creditorId === distribution.userId) continue;

      userRegistry.set(distribution.userId, distribution.user);

      const debtorId = distribution.userId;
      const share = Math.round(entry.price * (distribution.percent / 100));

      grossDebtMap[debtorId] ??= {};
      grossDebtMap[debtorId][creditorId] = (grossDebtMap[debtorId][creditorId] || 0) + share;
    }
  }

  // Calculate Net Debts & Group by Creditor
  const resultsByCreditor = new Map<string, DebtResult>();

  for (const debtorId of Object.keys(grossDebtMap)) {
    for (const creditorId of Object.keys(grossDebtMap[debtorId])) {

      const amountAtoB = grossDebtMap[debtorId]?.[creditorId] || 0;
      const amountBtoA = grossDebtMap[creditorId]?.[debtorId] || 0;
      const netAmount = amountAtoB - amountBtoA;

      // Only process positive net flow.
      // The reverse case (B owes A) is handled when the loop encounters that key pair.
      if (netAmount <= 0) continue;

      if (!resultsByCreditor.has(creditorId)) {
        resultsByCreditor.set(creditorId, {
          creditor: userRegistry.get(creditorId) as PublicUser,
          debtorData: []
        });
      }

      resultsByCreditor.get(creditorId)!.debtorData.push({
        debtor: userRegistry.get(debtorId) as PublicUser,
        amount: netAmount
      });
    }
  }

  return Array.from(resultsByCreditor.values());
}

// ------- ADDING SHOPPING ITEMS -------
export type ShoppingItemToAdd = {
  amount: string,
  name: string,
  categoryId?: string | null
};

/**
 * Adds all items at once, or none of them. Items whose name matches an existing item are reactivated. Every other item
 * needs a valid category. Base items that aren't selectable need one of their variants picked instead. If any category
 * or variant is missing, nothing is written and the items are returned, so the client can collect them and try again.
 */
export const addShoppingItems = async (items: ShoppingItemToAdd[]) => {
  const resolvedItems = [];
  for (const item of items) {
    const matchedItem = await findShoppingItem(item.name);
    // An unknown category (deleted in the meantime) has to be picked again.
    const category = !matchedItem && item.categoryId ? await findShoppingCategory(item.categoryId) : undefined;
    const variants = matchedItem && !matchedItem.selectable ? await findShoppingItemVariants(matchedItem.id) : [];

    resolvedItems.push({
      name: item.name,
      amount: item.amount,
      categoryId: category?.id ?? null,
      needsCategory: !matchedItem && !category,
      needsVariant: variants.length > 0,
      variants: variants.map((variant) => ({ id: variant.id, name: variant.name }))
    });
  }

  if (resolvedItems.some(item => item.needsCategory || item.needsVariant)) {
    return { committed: false, items: resolvedItems };
  }

  for (const item of resolvedItems) {
    // Looked up again, since the same name may occur more than once and is added by the first occurrence.
    const existingItem = await findShoppingItem(item.name);
    if (existingItem) {
      await reactivateShoppingItem(existingItem.id, item.amount);
    } else {
      await addShoppingItem(item.categoryId as string, item.name, item.amount);
    }
  }

  return { committed: true, items: resolvedItems };
};

// ------- TASKS -------
export const findTask = async (taskId: string) => {
  const db = getTx();

  return db.query.task.findFirst({
    where: eq(table.task.id, taskId),
    with: {
      dueUser: withoutPassword,
      completions: {}
    }
  }).execute();
};

export const findDueTasks = async (): Promise<TaskWithRelation[]> => {
  const db = getTx();

  return db.query.task.findMany({
    where: and(
      eq(table.task.done, false),
      or(
        lte(table.task.dueDate, formatDateToYYYYMMDD(new Date())),
        isNull(table.task.dueDate)
      )
    ),
    with: {
      dueUser: withoutPassword,
      completions: {}
    },
    orderBy: asc(table.task.dueDate)
  });
};

export const findUpcomingTasks = async (): Promise<TaskWithRelation[]> => {
  const db = getTx();

  return db.query.task.findMany({
    where: gt(table.task.dueDate, formatDateToYYYYMMDD(new Date())),
    with: {
      dueUser: withoutPassword,
      completions: {}
    },
    orderBy: asc(table.task.dueDate)
  });
};

export const findCompletedTasks = async (): Promise<TaskWithRelation[]> => {
  const db = getTx();

  return db.query.task.findMany({
    where: eq(table.task.done, true),
    with: {
      dueUser: withoutPassword,
      completions: {}
    },
    orderBy: asc(table.task.dueDate)
  });
};

export const addTask = async (type: TaskType, name: string, description: string, weekday: Weekday | null, interval: number | null, assignment: Assignment | null, userId: string | null, dueDate: string | null, endDate: string | null) => {
  const db = getTx();

  await db.insert(table.task).values({
    id: generateUUID(),
    name,
    description,
    type,
    dueWeekday: weekday,
    dueInterval: interval,
    assignment,
    dueUserId: userId,
    dueDate: getDueDateString(dueDate, weekday, interval),
    endDate
  });
};

export const updateTask = async (taskId: string, type: TaskType, name: string, description: string, weekday: Weekday | null, interval: number | null, assignment: Assignment | null, userId: string | null, dueDate: string | null, endDate: string | null) => {
  const db = getTx();

  await db.update(table.task)
    .set({
      name,
      description,
      type,
      dueWeekday: weekday as Weekday,
      dueInterval: interval,
      assignment,
      dueUserId: userId,
      dueDate: getDueDateString(dueDate, weekday, interval),
      endDate
    })
    .where(eq(table.task.id, taskId));
};

const getDueDateString = (dueDate: string | null, weekday: Weekday | null, interval: number | null) => {
  if (dueDate) {
    return dueDate;
  }

  if (weekday === null || interval === null) {
    return null;
  }

  return formatDateToYYYYMMDD(calculateNextDueDate(weekday, interval));
};

/**
 * Calculates the date of the next occurrence of a specific weekday based on the current time.
 */
function calculateNextDueDate(weekdayName: Weekday, interval: number): Date {
  const weekdayMap: { [key: string]: number } = {
    'sun': 0,
    'mon': 1,
    'tue': 2,
    'wed': 3,
    'thu': 4,
    'fri': 5,
    'sat': 6
  };

  const targetDayOfWeek = weekdayMap[weekdayName];

  const now = new Date();
  const currentDayOfWeek = now.getDay();

  // Figure out the distance between target and current weekday.
  let diff = targetDayOfWeek - currentDayOfWeek;
  // If the distance is positive, it means the closest target weekday is in the future. To make the following
  // calculation a bit simpler, we take away 7 days so that `diff` at this point will always point to the most recent
  // matching weekday.
  if (diff > 0) {
    diff -= 7;
  }

  // Now we can simply add 7 days per desired interval to know how many days it takes to get to the next target weekday.
  diff = diff + (7 * interval);

  // Create a new `Date` object starting from `now` and add the calculated difference in days.
  // This preserves the time of day from the `now` object.
  const nextDate = new Date(now);
  nextDate.setDate(now.getDate() + diff);

  return nextDate;
}

export const completeTask = async (task: Task, completionUserId: string | null = null): Promise<void> => {
  const db = getTx();

  const taskId = task.id;

  if (task.type === 'single') {
    await db.update(table.task).set({
      done: true,
      dueUserId: completionUserId
    }).where(eq(table.task.id, taskId)).execute();

    return;
  }

  await db.insert(table.taskCompletion).values({
    id: generateUUID(),
    taskId,
    userId: completionUserId as string,
    date: formatDateToYYYYMMDD(new Date())
  });

  const dueDate = formatDateToYYYYMMDD(calculateNextDueDate(task.dueWeekday as Weekday, task.dueInterval as number));
  if (task.endDate && task.endDate < dueDate) {
    await db.update(table.task)
      .set({ done: true })
      .where(eq(table.task.id, taskId))
      .execute();

    return;
  }

  const dueUserId = await findNextDueUserId(taskId);
  await db.update(table.task)
    .set({ dueDate, dueUserId })
    .where(eq(table.task.id, taskId))
    .execute();
};

/**
 * Finds which user is supposed to do the task next. This is determined by the following ordering:
 * 1. How often has the task been done already?
 *   => The user with the fewest completions is picked first.
 * 2. When was the first completion?
 *   => When multiple people has the same completion count, the one with the oldest completion is picked first.
 */
async function findNextDueUserId(taskId: string): Promise<string | null> {
  const db = getTx();

  const taskData = await db.select({
    dueUserId: table.task.dueUserId,
    assignment: table.task.assignment,
    householdId: table.task.householdId
  })
    .from(table.task)
    .where(eq(table.task.id, taskId));

  const task = taskData.at(0);
  if (!task) {
    throw new Error('entity not found');
  }

  if (task.assignment === Assignment.Someone) {
    return task.dueUserId;
  }

  if (task.assignment === Assignment.Noone) {
    return null;
  }

  const completionsPerUser = await db
    .select({
      id: table.user.id,
      completionCount: count(table.taskCompletion.id)
        .mapWith(Number)
        .as('completionCount'),
      earliestCompletionDate: min(table.taskCompletion.date).as('earliestCompletionDate')
    })
    .from(table.user)
    .leftJoin(
      table.taskCompletion,
      and(
        eq(table.user.id, table.taskCompletion.userId),
        eq(table.taskCompletion.taskId, taskId)
      )
    )
    // The user table has no row level security, so other households have to be excluded explicitly.
    .where(eq(table.user.householdId, task.householdId))
    .groupBy(table.user.id)
    .orderBy(asc(count(table.taskCompletion.id)), asc(min(table.taskCompletion.date)));

  return completionsPerUser[0].id;
}

export const countDueTasks = async (userId: string) => {
  const db = getTx();

  const tasks = await db.query.task.findMany({
    where: and(
      eq(table.task.done, false),
      eq(table.task.dueUserId, userId),
      lte(table.task.dueDate, formatDateToYYYYMMDD(new Date()))
    )
  }).execute();

  return tasks.length;
};

// ------- NOTIFICATIONS -------
// Notifications older than this are neither delivered nor kept. Prevents a flood of stale notifications after a
// device was offline for a while.
const NOTIFICATION_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const NOTIFICATION_BATCH_SIZE = 20;

export const addNotification = async (type: Notification['type'], actorUserId: string, subject: string) => {
  const db = getTx();

  await db.insert(table.notification).values({
    id: generateUUID(),
    createdAt: new Date(),
    type,
    actorUserId,
    subject
  });
};

// Notifications created by other users after the given point in time, oldest first.
export const findNotificationsSince = async (userId: string, since: Date) => {
  const db = getTx();

  const oldestDeliverable = new Date(Date.now() - NOTIFICATION_MAX_AGE_MS);

  return db.query.notification.findMany({
    where: and(
      ne(table.notification.actorUserId, userId),
      gt(table.notification.createdAt, since > oldestDeliverable ? since : oldestDeliverable)
    ),
    with: {
      actor: {
        columns: { username: true }
      }
    },
    orderBy: asc(table.notification.createdAt),
    limit: NOTIFICATION_BATCH_SIZE
  });
};

// Runs in the nightly jobs across all households.
export const deleteExpiredNotifications = async () => {
  const db = getTx();

  await db.delete(table.notification)
    .where(lt(table.notification.createdAt, new Date(Date.now() - NOTIFICATION_MAX_AGE_MS)));
};

// ------- DATABASE IMPORT -------
// Executes the queries of a dump with triggers and foreign key checks disabled. Raw SQL is unavoidable here, since the
// dump consists of plain statements. A savepoint is set beforehand, so the import can be undone via
// rollbackDatabaseImport() without rolling back the whole transaction.
export const importDatabaseDump = async (queries: string[]) => {
  const tx = await getAdminTx();

  // SET LOCAL automatically reverts when the transaction ends!
  // No need for a finally block to clean it up.
  await tx.execute(sql`SET LOCAL session_replication_role = 'replica';`);
  await tx.execute(sql`SAVEPOINT import`);

  for (const query of queries) {
    await tx.execute(sql.raw(query));
  }
};

export const rollbackDatabaseImport = async () => {
  const tx = getTx();

  await tx.execute(sql`ROLLBACK TO SAVEPOINT import`);
};

// ------- GENERIC -------

/**
 * Formats a Date object into a 'YYYY-MM-DD' string suitable for SQL DATE type.
 * @param date The Date object to format.
 * @returns The date formatted as 'YYYY-MM-DD'.
 */
function formatDateToYYYYMMDD(date: Date): string {
  const year = date.getFullYear();
  // getMonth() is 0-indexed, so add 1. padStart ensures two digits (e.g., '01' instead of '1').
  const month = (date.getMonth() + 1).toString().padStart(2, '0');
  // getDate() gets the day of the month. padStart ensures two digits.
  const day = date.getDate().toString().padStart(2, '0');

  return `${year}-${month}-${day}`;
}

function generateUUID() {
  // ID with 120 bits of entropy, or about the same as UUID v4.
  const bytes = crypto.getRandomValues(new Uint8Array(15));
  return encodeBase32LowerCase(bytes);
}

export function lower(value: AnyPgColumn): SQL {
  // Formatting would be a bit ugly, if this call was inlined rather than being in this helper function.
  return sql`lower
      (${value})`;
}
