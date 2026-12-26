import { BookData, compact, httpsUrl, yearOf } from "../book";
import { getJson, HttpError } from "../http";
import { bareTitle, Kind, packaging } from "../kinds";
import type { Provider } from "./types";

interface Item {
  title?: string;
  brand?: string;
  category?: string;
  images?: string[];
}

/** Only turns a barcode into a name. The other sources then fill in the rest. */
export const upcItemDb: Provider = {
  id: "upcitemdb",
  name: "UPCitemdb",
  kinds: ["movie", "music"],
  lastResort: true,
  about: "Finds the name behind a DVD or CD barcode. No key, 100 scans a day.",
  async byBarcode(ean) {
    const { items } = await getJson<{ items?: Item[] }>({ url: `https://api.upcitemdb.com/prod/trial/lookup?upc=${ean}` }).catch((e) => {
      // It doesn't know this code, or thinks that it isn't one.
      if (e instanceof HttpError && (e.status === 404 || e.status === 400)) return { items: [] };
      throw e;
    });
    return items?.[0] ? parseItem(items[0], ean) : null;
  },
};

export function parseItem(i: Item, ean: string): BookData | null {
  const title = i.title ?? "";
  const pack = packaging(title);
  const about = i.category || (pack.format ?? "");
  const other = /game|software|instrument|accessor|player|recorder|camera|equipment|toys|books|blank/i.test(about);
  const kind: Kind | null = other ? null : /\bmusic\b|\bCDs?\b|vinyl|\brecords\b|cassette/i.test(about) ? "music" : /dvd|\bvideos?\b|blu-?ray|4k|\bfilms?\b|movie/i.test(about) ? "movie" : null;
  if (!kind || !title) return null; // Something else with a barcode, like groceries.
  return compact({
    source: upcItemDb.name,
    kind,
    title: bareTitle(title),
    ...pack,
    year: yearOf(title.match(/[([][^)\]]*[)\]]/g)?.join(" ")),
    barcode: ean,
    cover: httpsUrl(i.images?.[0]),
  });
}
