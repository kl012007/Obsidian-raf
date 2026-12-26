import { BookData, compact, htmlToText, httpsUrl, names, yearOf } from "../book";
import { getJson } from "../http";
import type { Provider } from "./types";

interface Show {
  url?: string;
  name?: string;
  language?: string;
  genres?: string[];
  premiered?: string | null;
  runtime?: number | null;
  averageRuntime?: number | null;
  network?: { name?: string } | null;
  webChannel?: { name?: string } | null;
  summary?: string | null;
  image?: { original?: string; medium?: string } | null;
  _embedded?: { episodes?: { season?: number; number?: number | null }[]; cast?: { person?: { name?: string } }[]; crew?: { type?: string; person?: { name?: string } }[] };
}

const API = "https://api.tvmaze.com";

export const tvMaze: Provider = {
  id: "tvmaze",
  name: "TVmaze",
  kinds: ["series"],
  about: "TV series from everywhere, Turkish ones too, with all seasons and episodes. Free, no key.",
  byText: async (query) => (await getJson<{ show?: Show }[]>({ url: `${API}/search/shows?q=${encodeURIComponent(query)}` })).flatMap((r) => (r.show ? toBook(r.show) : [])),
  async byUrl(url) {
    const id = url.match(/^https:\/\/www\.tvmaze\.com\/shows\/(\d+)/)?.[1];
    return id ? toBook(await getJson<Show>({ url: `${API}/shows/${id}?embed[]=episodes&embed[]=cast&embed[]=crew` })) : null;
  },
  details: async (book) => (book.url ? ((await tvMaze.byUrl?.(book.url, "")) ?? null) : null),
};

function toBook(s: Show): BookData {
  const seasons: number[] = [];
  for (const e of s._embedded?.episodes ?? []) if (e.season && e.number) seasons[e.season - 1] = (seasons[e.season - 1] ?? 0) + 1;
  const lengths = Array.from(seasons, (n) => n ?? 0);
  // Some shows number their seasons by the year.
  const usable = lengths.length > 0 && lengths.length < 100 && lengths.every((n) => n > 0);
  return compact({
    source: tvMaze.name,
    kind: "series",
    title: s.name,
    authors: names(s._embedded?.crew?.filter((c) => c.type === "Creator").map((c) => c.person?.name)),
    cast: names(s._embedded?.cast?.slice(0, 8).map((c) => c.person?.name)),
    publisher: s.network?.name ?? s.webChannel?.name,
    year: yearOf(s.premiered),
    seasons: usable ? lengths.length : undefined,
    episodes: lengths.reduce((a, b) => a + b, 0) || undefined,
    episodesPerSeason: usable && lengths.length > 1 ? lengths : undefined,
    minutes: s.averageRuntime ?? s.runtime ?? undefined,
    language: s.language,
    genres: names(s.genres),
    description: htmlToText(s.summary),
    cover: httpsUrl(s.image?.original ?? s.image?.medium),
    url: httpsUrl(s.url),
  });
}
