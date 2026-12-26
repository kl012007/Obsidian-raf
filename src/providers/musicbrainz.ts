import { BookData, compact, languageName, names, toEan13, yearOf } from "../book";
import { getJson, HttpError } from "../http";
import { bothForms, type Provider } from "./types";

const BASE = "https://musicbrainz.org";
// MusicBrainz asks every app to say what it is.
const headers = { "User-Agent": "RafObsidianPlugin/1.0 (media library)" };

interface Release {
  id: string;
  title?: string;
  disambiguation?: string;
  date?: string;
  barcode?: string;
  "artist-credit"?: { name?: string }[];
  "label-info"?: { label?: { name?: string } | null }[];
  "text-representation"?: { language?: string | null };
  "release-group"?: { "first-release-date"?: string };
  genres?: { name?: string; count?: number }[];
  /** Only on a release's own page. */
  "cover-art-archive"?: { front?: boolean };
  media?: { format?: string | null; tracks?: { title?: string }[] }[];
}

/** One request a second is allowed. */
export const pace = { ms: 1200 };
let next = 0;

async function get<T>(path: string, again = 2): Promise<T> {
  const wait = next - Date.now();
  next = Math.max(next, Date.now()) + pace.ms;
  if (wait > 0) await new Promise((done) => window.setTimeout(done, wait));
  try {
    return await getJson<T>({ url: `${BASE}/ws/2/${path}&fmt=json`, headers });
  } catch (e) {
    // 503 is how it says that it is busy.
    if (again && e instanceof HttpError && e.status === 503) {
      next += pace.ms;
      return get(path, again - 1);
    }
    throw e;
  }
}

const search = async (query: string, limit: number, plain = false) =>
  // Without dismax, signs like : and / in a name are search commands.
  (await get<{ releases?: Release[] }>(`release?query=${encodeURIComponent(query)}&limit=${limit}${plain ? "&dismax=true" : ""}`)).releases ?? [];

const full = async (id: string) => toBook(await get<Release>(`release/${id}?inc=artist-credits+labels+recordings+release-groups+genres`));

export const musicBrainz: Provider = {
  id: "musicbrainz",
  name: "MusicBrainz",
  kinds: ["music"],
  about: "Free and open, no key. Knows barcodes, track lists and how many discs there are.",
  async byBarcode(ean) {
    const [hit] = await search(`barcode:(${bothForms(ean).join(" OR ")})`, 1);
    return hit ? { ...(await full(hit.id)), barcode: ean } : null;
  },
  byText: async (query) => (await search(query, 10, true)).map(toBook),
  async details(book) {
    const id = book.url?.match(/\/release\/([\w-]{36})$/)?.[1];
    return id ? full(id) : null;
  },
};

function toBook(r: Release): BookData {
  const media = r.media ?? [];
  const format = media[0]?.format ?? "";
  return compact({
    source: musicBrainz.name,
    kind: "music",
    title: r.title,
    authors: names(r["artist-credit"]?.map((a) => a.name)),
    publisher: names(r["label-info"]?.map((l) => l.label?.name))?.[0],
    year: yearOf(r["release-group"]?.["first-release-date"]) ?? yearOf(r.date),
    barcode: toEan13(r.barcode) ?? undefined,
    format: /vinyl/i.test(format) ? "Vinyl" : /cassette/i.test(format) ? "Cassette" : /cd/i.test(format) ? "CD" : undefined,
    discs: media.length || undefined,
    // It can also be a remark about one pressing, like "made in Italy".
    edition: /edition|version|deluxe|remaster|expanded|anniversary|special|limited|box/i.test(r.disambiguation ?? "") ? r.disambiguation : undefined,
    language: languageName(r["text-representation"]?.language),
    genres: names([...(r.genres ?? [])].sort((a, b) => (b.count ?? 0) - (a.count ?? 0)).map((g) => g.name))?.slice(0, 5),
    tracks: media.flatMap((m) => m.tracks ?? []).map((t) => t.title ?? "").filter(Boolean),
    cover: r["cover-art-archive"]?.front ? `https://coverartarchive.org/release/${r.id}/front-500` : undefined,
    url: `${BASE}/release/${r.id}`,
  });
}
