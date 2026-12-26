import { BookData, compact, httpsUrl, languageName, names, pagesOf, yearOf } from "../book";
import { getJson } from "../http";
import type { Provider } from "./types";

const BASE = "https://inventaire.io";

interface Entity {
  uri?: string;
  type?: string;
  labels?: Record<string, string>;
  claims?: Record<string, unknown[]>;
  image?: { url?: string };
  originalLang?: string;
}
type Entities = Record<string, Entity>;

/** Wikidata's codes for the languages seen most often. */
const LANGS: Record<string, string> = {
  "wd:Q256": "tr", "wd:Q1860": "en", "wd:Q188": "de", "wd:Q150": "fr", "wd:Q1321": "es",
  "wd:Q652": "it", "wd:Q7737": "ru", "wd:Q13955": "ar", "wd:Q36368": "ku", "wd:Q5287": "ja",
};

const label = (e?: Entity) => e?.labels && (e.labels.tr ?? e.labels.en ?? e.labels.fromclaims ?? Object.values(e.labels)[0]);
const first = (e: Entity | undefined, prop: string) => e?.claims?.[prop]?.[0];

export const inventaire: Provider = {
  id: "inventaire",
  name: "Inventaire",
  kinds: ["book"],
  about: "Open data built on Wikidata, no key.",

  async byIsbn(isbn) {
    const res = await getJson<{ entities?: Entities }>({
      url: `${BASE}/api/entities?action=by-uris&uris=isbn:${isbn}&relatives=wdt:P629|wdt:P50|wdt:P655|wdt:P123`,
    });
    return parseEdition(isbn, res.entities ?? {});
  },
  async byText(query) {
    const res = await getJson<{ results?: { uri?: string; label?: string; description?: string; image?: string[] | string }[] }>({
      url: `${BASE}/api/search?types=works&search=${encodeURIComponent(query)}&lang=tr&limit=5`,
    });
    // Works carry no author in search results, so only the title is certain.
    return (res.results ?? []).map((r) =>
      compact({ source: this.name, title: r.label, url: r.uri ? `${BASE}/entity/${r.uri}` : undefined })
    );
  },
};

export function parseEdition(isbn: string, all: Entities): BookData | null {
  const edition = Object.values(all).find((e) => e.type === "edition");
  if (!edition) return null;
  const work = all[String(first(edition, "wdt:P629"))];
  const people = (e: Entity | undefined, prop: string) => names(e?.claims?.[prop]?.map((uri) => label(all[String(uri)])));
  const image = edition.image?.url;
  return compact({
    source: inventaire.name,
    title: (first(edition, "wdt:P1476") as string | undefined) ?? label(edition),
    subtitle: first(edition, "wdt:P1680") as string | undefined,
    authors: people(work, "wdt:P50"),
    translators: people(edition, "wdt:P655"),
    publisher: label(all[String(first(edition, "wdt:P123"))]),
    year: yearOf(first(edition, "wdt:P577")),
    pages: pagesOf(first(edition, "wdt:P1104")),
    isbn,
    language: languageName(LANGS[String(first(edition, "wdt:P407"))] ?? edition.originalLang),
    cover: httpsUrl(image?.startsWith("/") ? BASE + image : image),
    url: `${BASE}/entity/isbn:${isbn}`,
  });
}
