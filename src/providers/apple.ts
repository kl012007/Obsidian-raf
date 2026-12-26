import { BookData, compact, htmlToText, httpsUrl, isTurkishIsbn, names, yearOf } from "../book";
import { getJson } from "../http";
import type { Kind } from "../kinds";
import { bothForms, type Provider } from "./types";

interface Item {
  wrapperType?: string;
  trackName?: string;
  collectionName?: string;
  artistName?: string;
  description?: string;
  genres?: string[];
  primaryGenreName?: string;
  artworkUrl100?: string;
  trackViewUrl?: string;
  collectionViewUrl?: string;
  releaseDate?: string;
}

const API = "https://itunes.apple.com";
const get = async (url: string, kind: Kind) =>
  ((await getJson<{ results?: Item[] }>({ url })).results ?? []).filter((i) => kind !== "music" || i.wrapperType === "collection").map((i) => toBook(i, kind));

export const apple: Provider = {
  id: "apple",
  name: "Apple",
  kinds: ["book", "music"],
  about: "No key. Large covers, for e-books and albums.",
  byIsbn: async (isbn) => {
    const [hit] = await get(`${API}/lookup?isbn=${isbn}&country=${isTurkishIsbn(isbn) ? "tr" : "us"}`, "book");
    return hit ? { ...hit, isbn } : null;
  },
  async byBarcode(ean) {
    for (const code of bothForms(ean).reverse()) {
      const [hit] = await get(`${API}/lookup?upc=${code}&country=us`, "music");
      if (hit) return { ...hit, barcode: ean };
    }
    return null;
  },
  async byText(query, _key, kind) {
    const what = kind === "music" ? "media=music&entity=album" : "media=ebook&entity=ebook";
    const lists = await Promise.allSettled(
      ["tr", "us"].map((c) => get(`${API}/search?term=${encodeURIComponent(query)}&country=${c}&${what}&limit=5`, kind))
    );
    const failed = lists.find((l) => l.status === "rejected");
    if (failed && lists.every((l) => l.status === "rejected")) throw failed.reason;
    return lists.flatMap((l) => (l.status === "fulfilled" ? l.value : []));
  },
};

function toBook(i: Item, kind: Kind): BookData {
  const music = kind === "music";
  return compact({
    source: apple.name,
    kind,
    title: music ? i.collectionName : i.trackName,
    authors: music ? names([i.artistName]) : names(i.artistName?.split(/,|&/)),
    genres: names(music ? [i.primaryGenreName] : i.genres?.filter((g) => !/^(books|kitaplar|kitap)$/i.test(g))),
    // For books this is when the e-book came out, not the book.
    year: music ? yearOf(i.releaseDate) : undefined,
    description: htmlToText(i.description),
    cover: httpsUrl(i.artworkUrl100)?.replace(/\/\d+x\d+bb\./, "/600x600bb."),
    url: httpsUrl(music ? i.collectionViewUrl : i.trackViewUrl),
  });
}
