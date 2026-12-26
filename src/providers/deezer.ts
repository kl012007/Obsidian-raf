import { BookData, compact, httpsUrl, names, toEan13, yearOf } from "../book";
import { getJson } from "../http";
import { bothForms, type Provider } from "./types";
import { t } from "../words";

const API = "https://api.deezer.com";

interface Album {
  id?: number;
  title?: string;
  upc?: string;
  label?: string;
  link?: string;
  duration?: number;
  release_date?: string;
  cover_xl?: string;
  artist?: { name?: string };
  genres?: { data?: { name?: string }[] };
  tracks?: { data?: { title?: string }[] };
  error?: { message?: string; code?: number };
}

/** Deezer reports problems inside a normal answer. 800 means that it doesn't know the album. */
async function get<T extends { error?: { message?: string; code?: number } }>(path: string): Promise<T> {
  const res = await getJson<T>({ url: `${API}/${path}` });
  if (res.error && res.error.code !== 800) throw new Error(res.error.message ?? t("Deezer refused"));
  return res;
}

const album = async (id: string | number) => {
  const a = await get<Album>(`album/${id}`);
  return a.title ? toBook(a) : null;
};

export const deezer: Provider = {
  id: "deezer",
  name: "Deezer",
  kinds: ["music"],
  about: "No key. Wide catalogue with large covers, including Turkish music.",
  async byBarcode(ean) {
    for (const code of bothForms(ean).reverse()) {
      const hit = await album(`upc:${code}`);
      if (hit) return { ...hit, barcode: ean };
    }
    return null;
  },
  byText: async (query) =>
    ((await get<{ data?: Album[]; error?: Album["error"] }>(`search/album?q=${encodeURIComponent(query)}&limit=10`)).data ?? []).map(toBook),
  async details(book) {
    const id = book.url?.match(/\/album\/(\d+)$/)?.[1];
    return id ? album(id) : null;
  },
};

function toBook(a: Album): BookData {
  return compact({
    source: deezer.name,
    kind: "music",
    title: a.title,
    authors: names([a.artist?.name]),
    publisher: a.label,
    year: yearOf(a.release_date),
    minutes: a.duration ? Math.round(a.duration / 60) : undefined,
    barcode: toEan13(a.upc) ?? undefined,
    genres: names(a.genres?.data?.map((g) => g.name)),
    tracks: a.tracks?.data?.map((t) => t.title ?? "").filter(Boolean),
    cover: httpsUrl(a.cover_xl),
    url: a.id ? `https://www.deezer.com/album/${a.id}` : undefined,
  });
}
