import { BookData, compact, fold, httpsUrl, languageName, yearOf } from "../book";
import { getJson } from "../http";
import type { Provider } from "./types";

interface Series {
  api_url?: string;
  name?: string;
  language?: string;
  year_began?: number;
  active_issues?: unknown[];
  publisher?: string;
  binding?: string;
}

const API = "https://www.comics.org/api";
const plain = (name?: string): string => fold(name ?? "").replace(/^the /, "");
const page = (api?: string): string | undefined => api?.replace(/^https?:\/\/www\.comics\.org\/api\/series\/(\d+)\/.*$/, "https://www.comics.org/series/$1/");

export const gcd: Provider = {
  id: "gcd",
  name: "Grand Comics Database",
  kinds: ["comic"],
  about: "Comics from all over the world, old ones too, made by volunteers. Free, no key.",
  async byText(query) {
    const { results = [] } = await getJson<{ results?: Series[] }>({ url: `${API}/series/name/${encodeURIComponent(query)}/?format=json` });
    // They come by the alphabet. The name itself goes first, and of those the longest run.
    const q = plain(query);
    const far = (s: Series) => (plain(s.name) === q ? 0 : plain(s.name).startsWith(q) ? 1 : 2);
    return results.sort((a, b) => far(a) - far(b) || (b.active_issues?.length ?? 0) - (a.active_issues?.length ?? 0)).slice(0, 12).map(toBook);
  },
  async byUrl(url) {
    const id = url.match(/^https:\/\/www\.comics\.org\/series\/(\d+)/)?.[1];
    if (!id) return null;
    const s = await getJson<Series>({ url: `${API}/series/${id}/?format=json` });
    const maker = httpsUrl(s.publisher);
    const { name } = maker?.startsWith(`${API}/`) ? await getJson<{ name?: string }>({ url: maker }).catch(() => ({ name: undefined })) : { name: undefined };
    return { ...toBook(s), ...(name ? { publisher: name } : {}) };
  },
  details: async (book) => (book.url ? ((await gcd.byUrl?.(book.url, "")) ?? null) : null),
};

function toBook(s: Series): BookData {
  return compact({
    source: gcd.name,
    kind: "comic",
    whole: true,
    title: s.name,
    year: yearOf(s.year_began),
    issues: s.active_issues?.length || undefined,
    language: languageName(s.language),
    url: page(s.api_url),
  });
}
