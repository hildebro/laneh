// noinspection JSUnusedGlobalSymbols Intellij doesn't see the usage, because it's through
// auto-generated files.

import type { User } from '$lib/backend/db/schema';
import type { ItemEditorState } from '$lib/itemEditor';

declare global {
  namespace App {
    interface Locals {
      user: User | undefined;
    }
    interface PageState {
      itemEditor?: ItemEditorState;
    }
  }
  const __APP_VERSION__: string;
  const __CAPACITOR_BUILD__: boolean;
}

export {};
