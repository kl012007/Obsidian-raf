import { BookData, compact, httpsUrl, names, yearOf } from "../book";
import { getJson } from "../http";
import type { Kind } from "../kinds";
import type { Provider } from "./types";

const API = "https://www.wikidata.org/w/api.php?format=json&";
const headers = { "User-Agent": "RafObsidianPlugin/1.0 (media library)" };

interface Entity {
  id: string;
  labels?: Record<string, { value?: string }>;
  descriptions?: Record<string, { value?: string }>;
  sitelinks?: Record<string, { title?: string }>;
  claims?: Record<string, { mainsnak?: { datavalue?: { value?: unknown } } }[]>;
}

const entities = async (ids: string[], props: string): Promise<Record<string, Entity>> =>
  ids.length
    ? ((await getJson<{ entities?: Record<string, Entity> }>({ url: `${API}action=wbgetentities&ids=${ids.slice(0, 50).join("|")}&props=${props}&languages=tr|en|mul&sitefilter=enwiki|trwiki`, headers })).entities ?? {})
    : {};

const label = (e?: Entity) => (e?.labels?.en ?? e?.labels?.mul ?? e?.labels?.tr)?.value;
const values = (e: Entity, prop: string) => (e.claims?.[prop] ?? []).map((c) => c.mainsnak?.datavalue?.value);
const links = (e: Entity, prop: string) => values(e, prop).flatMap((v) => (v as { id?: string } | undefined)?.id ?? []);

/** Values of P31, "instance of": film; television series and miniseries; comics, comic book series, limited series and comic album. */
const WHAT: Partial<Record<Kind, string[]>> = {
  movie: ["Q11424"],
  series: ["Q5398426", "Q1259759"],
  comic: ["Q1004", "Q14406742", "Q3297186", "Q2831984"],
};
/** Director, creator, writer; studio and network, publisher. */
const MAKERS = ["P57", "P170", "P50", "P449", "P123"];

export const wikidata: Provider = {
  id: "wikidata",
  name: "Wikidata",
  kinds: ["movie", "series", "comic"],
  about: "Free and open, no key. Posters and descriptions come from Wikipedia.",
  async byText(query, _key, kind) {
    const is = WHAT[kind] ?? WHAT.movie ?? [];
    const found = await getJson<{ query?: { search?: { title?: string }[] } }>({
      url: `${API}action=query&list=search&srlimit=6&srsearch=${encodeURIComponent(`${query} haswbstatement:${is.map((q) => `P31=${q}`).join("|")}`)}`, headers,
    });
    const ids = (found.query?.search ?? []).flatMap((s) => s.title ?? []);
    const films = await entities(ids, "labels|claims|sitelinks");
    const people = await entities([...new Set(Object.values(films).flatMap((f) => [...MAKERS.flatMap((p) => links(f, p).slice(0, 3)), ...links(f, "P161").slice(0, 5)]))], "labels");
    const pages = { ...(await articles(films, "tr")), ...(await articles(films, "en")) };
    return ids.flatMap((id) => (films[id] ? compact({ ...toBook(films[id], people, kind), ...pages[id] }) : []));
  },
};

/** Poster and first paragraph from each film's Wikipedia article. */
async function articles(films: Record<string, Entity>, lang: "en" | "tr"): Promise<Record<string, Partial<BookData>>> {
  const titles = new Map(Object.values(films).flatMap((f) => {
    const title = f.sitelinks?.[`${lang}wiki`]?.title;
    // The Turkish article is only for films without an English one.
    return title && (lang === "en" || !f.sitelinks?.enwiki) ? [[title, f.id] as const] : [];
  }));
  if (!titles.size) return {};
  const url = `https://${lang}.wikipedia.org/w/api.php?format=json&action=query&prop=pageimages%7Cextracts&piprop=thumbnail&pithumbsize=500&pilicense=any&exintro=1&explaintext=1&exlimit=max&titles=${encodeURIComponent([...titles.keys()].join("|"))}`;
  const res = await getJson<{ query?: { pages?: Record<string, { title?: string; extract?: string; thumbnail?: { source?: string } }> } }>({ url, headers }).catch(() => null);
  return Object.fromEntries(Object.values(res?.query?.pages ?? {}).flatMap((p) => {
    const id = titles.get(p.title ?? "");
    return id ? [[id, { cover: httpsUrl(p.thumbnail?.source), description: p.extract?.trim().split("\n")[0] }]] : [];
  }));
}

export function toBook(f: Entity, people: Record<string, Entity>, kind: Kind = "movie"): BookData {
  const who = (prop: string, max: number) => names(links(f, prop).slice(0, max).map((id) => label(people[id])));
  const years = [...values(f, "P577"), ...(kind === "movie" ? [] : [...values(f, "P580"), ...values(f, "P571")])].flatMap((v) => yearOf((v as { time?: string } | undefined)?.time) ?? []);
  const title = label(f);
  const original = (values(f, "P1476")[0] as { text?: string } | undefined)?.text;
  const length = Number((values(f, "P2047")[0] as { amount?: string } | undefined)?.amount);
  const amount = (prop: string) => Number((values(f, prop)[0] as { amount?: string } | undefined)?.amount) || undefined;
  return compact({
    source: wikidata.name,
    kind,
    ...(kind === "comic" ? { whole: true } : {}),
    title,
    originalTitle: original === title ? undefined : original,
    authors: kind === "movie" ? who("P57", 3) : (who("P170", 3) ?? (kind === "comic" ? who("P50", 3) : undefined)),
    publisher: kind === "series" ? who("P449", 1)?.[0] : kind === "comic" ? who("P123", 1)?.[0] : undefined,
    seasons: kind === "series" ? amount("P2437") : undefined,
    episodes: kind === "series" ? amount("P1113") : undefined,
    cast: who("P161", 5),
    year: years.length ? Math.min(...years) : undefined,
    minutes: length > 0 ? Math.round(length) : undefined,
    url: `https://www.wikidata.org/wiki/${f.id}`,
  });
}
