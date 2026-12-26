import { BookData, compact, htmlToText, httpsUrl, names, yearOf } from "../book";
import { getJson } from "../http";
import type { Provider } from "./types";
import { t } from "../words";

interface Volume {
  id?: number;
  name?: string;
  start_year?: string | null;
  publisher?: { name?: string } | null;
  count_of_issues?: number;
  image?: { super_url?: string; medium_url?: string } | null;
  site_detail_url?: string;
  deck?: string | null;
  description?: string | null;
  people?: { name?: string; count?: string }[];
}

const FIELDS = "id,name,start_year,publisher,count_of_issues,image,site_detail_url,deck,description";

async function ask<T>(path: string, key: string): Promise<T> {
  const { results, status_code: code, error } = await getJson<{ results?: T; status_code?: number; error?: string }>({ url: `https://comicvine.gamespot.com/api/${path}&format=json&api_key=${encodeURIComponent(key)}` });
  if (code !== 1 || !results) throw new Error(code === 100 ? t("The key isn't right") : code === 107 ? t("Too many requests, try again later") : (error ?? t("Unexpected answer")));
  return results;
}

export const comicVine: Provider = {
  id: "comicvine",
  name: "Comic Vine",
  kinds: ["comic"],
  about: "The largest source for comics: covers, creators and the number of issues.",
  key: { required: true, help: "Free account. The key is shown right on the page.", url: "https://comicvine.gamespot.com/api/" },
  byText: async (query, key) => (await ask<Volume[]>(`search/?resources=volume&limit=12&field_list=${FIELDS}&query=${encodeURIComponent(query)}`, key)).map(toBook),
  async byUrl(url, key) {
    const id = url.match(/^https:\/\/comicvine\.gamespot\.com\/[^/]+\/4050-(\d+)/)?.[1];
    return id && key ? toBook(await ask<Volume>(`volume/4050-${id}/?field_list=${FIELDS},people`, key)) : null;
  },
  details: async (book, key) => (book.url ? ((await comicVine.byUrl?.(book.url, key)) ?? null) : null),
};

function toBook(v: Volume): BookData {
  return compact({
    source: comicVine.name,
    kind: "comic",
    whole: true,
    title: v.name,
    // Those who worked on the most issues.
    authors: names([...(v.people ?? [])].sort((a, b) => Number(b.count) - Number(a.count)).slice(0, 3).map((p) => p.name)),
    publisher: v.publisher?.name,
    year: yearOf(v.start_year),
    issues: v.count_of_issues || undefined,
    description: v.deck || htmlToText(v.description)?.split("\n")[0],
    cover: httpsUrl(v.image?.super_url ?? v.image?.medium_url),
    url: httpsUrl(v.site_detail_url),
  });
}
