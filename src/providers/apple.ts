import { BookData, compact, htmlToText, httpsUrl, isTurkishIsbn, names } from "../book";
import { getJson } from "../http";
import type { Provider } from "./types";

interface Item {
  trackName?: string;
  artistName?: string;
  description?: string;
  genres?: string[];
  artworkUrl100?: string;
  trackViewUrl?: string;
}

const API = "https://itunes.apple.com";
const get = async (url: string) => ((await getJson<{ results?: Item[] }>({ url })).results ?? []).map(toBook);

export const apple: Provider = {
  id: "apple",
  name: "Apple Books",
  about: "No key. Large covers and descriptions, e-books only.",
  byIsbn: async (isbn) => {
    const [hit] = await get(`${API}/lookup?isbn=${isbn}&country=${isTurkishIsbn(isbn) ? "tr" : "us"}`);
    return hit ? { ...hit, isbn } : null;
  },
  async byText(query) {
    const lists = await Promise.allSettled(
      ["tr", "us"].map((c) => get(`${API}/search?term=${encodeURIComponent(query)}&country=${c}&media=ebook&entity=ebook&limit=5`))
    );
    const failed = lists.find((l) => l.status === "rejected");
    if (failed && lists.every((l) => l.status === "rejected")) throw failed.reason;
    return lists.flatMap((l) => (l.status === "fulfilled" ? l.value : []));
  },
};

function toBook(i: Item): BookData {
  // The release date is left out: it is when the e-book came out, not the book.
  return compact({
    source: apple.name,
    title: i.trackName,
    authors: names(i.artistName?.split(/,|&/)),
    genres: names(i.genres?.filter((g) => !/^(books|kitaplar|kitap)$/i.test(g))),
    description: htmlToText(i.description),
    cover: httpsUrl(i.artworkUrl100)?.replace(/\/\d+x\d+bb\./, "/600x600bb."),
    url: httpsUrl(i.trackViewUrl),
  });
}
