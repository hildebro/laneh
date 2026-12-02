/**
 * What the item editor panel on the items settings page shows. Kept in the page state (shallow routing), so going back
 * closes the panel.
 */
export type ItemEditorState =
  // A new item. With a parent, it is added as a variant of it.
  | { mode: 'add', parentId: string | null }
  // One item gets the full form, several items only the fields that can be changed together.
  | { mode: 'edit', itemIds: string[] }
  | { mode: 'merge', itemIds: string[] };

// Same as the unaccent(lower()) comparison in the database, e.g. "Möhre" and "mohre" are the same.
export const normalizeSearch = (text: string) => text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
