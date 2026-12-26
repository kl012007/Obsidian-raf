import { BookData, compact, httpsUrl, yearOf } from "../book";
import { getJson } from "../http";
import type { Kind } from "../kinds";
import type { Provider } from "./types";

interface Entry {
  attributes?: {
    slug?: string;
    canonicalTitle?: string;
    titles?: Record<string, string | null>;
    synopsis?: string | null;
    startDate?: string | null;
    subtype?: string;
    volumeCount?: number | null;
    chapterCount?: number | null;
    episodeCount?: number | null;
    episodeLength?: number | null;
    posterImage?: { original?: string; large?: string } | null;
  };
}

const get = async (what: string, query: string): Promise<BookData[]> => {
  const { data } = await getJson<{ data?: Entry[] }>({ url: `https://kitsu.app/api/edge/${what}?${query}`, headers: { Accept: "application/vnd.api+json" } });
  return (data ?? []).filter((e) => e.attributes?.subtype !== "novel").map((e) => toBook(e, what as Kind));
};

export const kitsu: Provider = {
  id: "kitsu",
  name: "Kitsu",
  kinds: ["manga", "anime"],
  about: "Manga and anime, no key. Fills gaps of the others.",
  byText: (query, _key, kind) => get(kind === "anime" ? "anime" : "manga", `filter[text]=${encodeURIComponent(query)}&page[limit]=10`),
  async byUrl(url) {
    const [, what, slug] = url.match(/^https:\/\/kitsu\.app\/(anime|manga)\/([^/?#]+)/) ?? [];
    return slug ? ((await get(what, `filter[slug]=${slug}`))[0] ?? null) : null;
  },
};

function toBook({ attributes: a = {} }: Entry, kind: Kind): BookData {
  const title = a.titles?.en || a.titles?.en_us || a.canonicalTitle;
  return compact({
    source: kitsu.name,
    kind,
    whole: true,
    title,
    originalTitle: [a.titles?.en_jp, a.titles?.ja_jp, a.canonicalTitle].find((t) => t && t !== title) ?? undefined,
    year: yearOf(a.startDate),
    volumes: a.volumeCount || undefined,
    chapters: a.chapterCount || undefined,
    episodes: a.episodeCount || undefined,
    minutes: a.episodeLength || undefined,
    description: a.synopsis?.replace(/\s*\((?:Source|from)[^()]*\)\s*$/i, "") || undefined,
    cover: httpsUrl(a.posterImage?.large ?? a.posterImage?.original),
    url: a.slug ? `https://kitsu.app/${kind}/${a.slug}` : undefined,
  });
}
