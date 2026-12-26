import { BookData, compact, htmlToText, httpsUrl, languageName, names, pagesOf, toIsbn13, yearOf } from "../book";
import { getJson } from "../http";
import type { Provider } from "./types";

interface Volume {
  volumeInfo?: {
    title?: string;
    subtitle?: string;
    authors?: string[];
    publisher?: string;
    publishedDate?: string;
    description?: string;
    industryIdentifiers?: { type?: string; identifier?: string }[];
    pageCount?: number;
    categories?: string[];
    imageLinks?: { thumbnail?: string; smallThumbnail?: string };
    language?: string;
    infoLink?: string;
  };
}

const volumes = async (q: string, key: string, max: number): Promise<BookData[]> => {
  const res = await getJson<{ items?: Volume[] }>({
    url:
      `https://www.googleapis.com/books/v1/volumes?q=${encodeURIComponent(q)}&maxResults=${max}&printType=books` +
      (key ? `&key=${encodeURIComponent(key)}` : ""),
  });
  return (res.items ?? []).map(toBook);
};

export const google: Provider = {
  id: "google",
  name: "Google Books",
  kinds: ["book"],
  about: "Wide catalogue with descriptions, in Turkish and English.",
  key: {
    required: false,
    help: "Free. Without your own key, Google often refuses because everyone shares one daily limit.",
    url: "https://console.cloud.google.com/apis/library/books.googleapis.com",
  },
  // Google sometimes answers an ISBN search with a different book, so the ISBN must match.
  byIsbn: async (isbn, key) => (await volumes(`isbn:${isbn}`, key, 5)).find((b) => b.isbn === isbn) ?? null,
  byText: (query, key) => volumes(query, key, 10),
};

function toBook({ volumeInfo: v = {} }: Volume): BookData {
  const ids = v.industryIdentifiers ?? [];
  const isbn = toIsbn13(ids.find((i) => i.type === "ISBN_13")?.identifier) ?? toIsbn13(ids.find((i) => i.type === "ISBN_10")?.identifier);
  return compact({
    source: google.name,
    title: v.title,
    subtitle: v.subtitle,
    authors: names(v.authors),
    publisher: v.publisher,
    year: yearOf(v.publishedDate),
    pages: pagesOf(v.pageCount),
    isbn: isbn ?? undefined,
    language: languageName(v.language),
    genres: names(v.categories?.flatMap((c) => c.split("/"))),
    description: htmlToText(v.description),
    cover: httpsUrl(v.imageLinks?.thumbnail ?? v.imageLinks?.smallThumbnail)?.replace("&edge=curl", ""),
    url: httpsUrl(v.infoLink),
  });
}
