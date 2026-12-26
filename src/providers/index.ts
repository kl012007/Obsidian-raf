import { apple } from "./apple";
import { deezer } from "./deezer";
import { dr } from "./dr";
import { google } from "./google";
import { hardcover } from "./hardcover";
import { inventaire } from "./inventaire";
import { kitapyurdu } from "./kitapyurdu";
import { musicBrainz } from "./musicbrainz";
import { openLibrary } from "./openlibrary";
import { tmdb } from "./tmdb";
import type { Kind } from "../kinds";
import type { Provider } from "./types";
import { upcItemDb } from "./upcitemdb";
import { wikidata } from "./wikidata";

/** For each kind, in default rank order. */
const ORDER: Record<Kind, readonly Provider[]> = {
  book: [dr, kitapyurdu, google, openLibrary, hardcover, inventaire, apple],
  movie: [tmdb, wikidata, upcItemDb],
  music: [musicBrainz, deezer, apple, dr, upcItemDb],
};
export const providersOf = (kind: Kind): readonly Provider[] => ORDER[kind];
export const PROVIDERS: readonly Provider[] = [...new Set(Object.values(ORDER).flat())];
export type { Provider } from "./types";
