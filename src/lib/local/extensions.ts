import type { Extension } from '@electric-sql/pglite';
// The package exports don't expose the bundles, so they are imported by path.
import pgTrgmBundle from '/node_modules/@electric-sql/pglite/dist/pg_trgm.tar.gz?inline';
import unaccentBundle from '/node_modules/@electric-sql/pglite/dist/unaccent.tar.gz?inline';

// PGlite's own extensions fetch their bundles as separate .gz assets. The Android build unpacks assets ending in .gz and
// drops the extension, so those requests fail in the app and the migrations can't create the extensions. The bundles
// are inlined as data URLs instead, which PGlite fetches and unpacks the same way. The contrib modules aren't imported,
// so their .gz assets aren't emitted either.
function inlined(name: string, bundle: string): Extension {
  return { name, setup: async () => ({ bundlePath: new URL(bundle) }) };
}

export const localExtensions = {
  pg_trgm: inlined('pg_trgm', pgTrgmBundle),
  unaccent: inlined('unaccent', unaccentBundle)
};
