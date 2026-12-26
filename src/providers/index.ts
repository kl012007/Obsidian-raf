import { apple } from "./apple";
import { dr } from "./dr";
import { google } from "./google";
import { hardcover } from "./hardcover";
import { inventaire } from "./inventaire";
import { kitapyurdu } from "./kitapyurdu";
import { openLibrary } from "./openlibrary";
import type { Provider } from "./types";

/** In default rank order. */
export const PROVIDERS: readonly Provider[] = [dr, kitapyurdu, google, openLibrary, hardcover, inventaire, apple];
export type { Provider } from "./types";
