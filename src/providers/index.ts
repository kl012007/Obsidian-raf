import { aniList } from "./anilist";
import { apple } from "./apple";
import { comicVine } from "./comicvine";
import { deezer } from "./deezer";
import { dr } from "./dr";
import { gcd } from "./gcd";
import { google } from "./google";
import { hardcover } from "./hardcover";
import { inventaire } from "./inventaire";
import { kitapyurdu } from "./kitapyurdu";
import { kitsu } from "./kitsu";
import { musicBrainz } from "./musicbrainz";
import { openLibrary } from "./openlibrary";
import { tmdb } from "./tmdb";
import { tvMaze } from "./tvmaze";
import type { Kind } from "../kinds";
import type { Provider } from "./types";
import { upcItemDb } from "./upcitemdb";
import { wikidata } from "./wikidata";

/** For each kind, in default rank order. */
const ORDER: Record<Kind, readonly Provider[]> = {
  book: [dr, kitapyurdu, google, openLibrary, hardcover, inventaire, apple],
  comic: [comicVine, gcd, wikidata, google, dr, kitapyurdu, openLibrary, hardcover, inventaire],
  manga: [aniList, kitsu, google, dr, kitapyurdu, openLibrary, hardcover, inventaire],
  movie: [tmdb, wikidata, upcItemDb],
  series: [tmdb, tvMaze, wikidata],
  anime: [aniList, kitsu],
  music: [musicBrainz, deezer, apple, dr, upcItemDb],
};
export const providersOf = (kind: Kind): readonly Provider[] => ORDER[kind];
export const PROVIDERS: readonly Provider[] = [...new Set(Object.values(ORDER).flat())];
export type { Provider } from "./types";
