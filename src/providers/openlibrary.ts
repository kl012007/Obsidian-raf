import { BookData, compact, httpsUrl, languageName, names, pagesOf, toIsbn13, yearOf } from "../book";
import { getJson } from "../http";
import type { Provider } from "./types";

const BASE = "https://openlibrary.org";

interface Edition {
  title?: string;
  subtitle?: string;
  authors?: { name?: string }[];
  publishers?: { name?: string }[];
  number_of_pages?: number;
  publish_date?: string;
  subjects?: { name?: string }[];
  cover?: { large?: string; medium?: string };
  url?: string;
}

interface Doc {
  key?: string;
  title?: string;
  subtitle?: string;
  author_name?: string[];
  first_publish_year?: number;
  cover_i?: number;
  language?: string[];
  isbn?: string[];
  number_of_pages_median?: number;
  publisher?: string[];
}

export const openLibrary: Provider = {
  id: "openlibrary",
  name: "Open Library",
  kinds: ["book"],
  about: "Free and open, no key. Good for English, decent for Turkish.",

  async byIsbn(isbn) {
    const id = `ISBN:${isbn}`;
    const [data, details] = await Promise.all([
      getJson<Record<string, Edition>>({ url: `${BASE}/api/books?bibkeys=${id}&jscmd=data&format=json` }),
      // Only this form of the record says which language the edition is in.
      getJson<Record<string, { details?: { languages?: { key?: string }[]; translated_from?: unknown } }>>({
        url: `${BASE}/api/books?bibkeys=${id}&jscmd=details&format=json`,
      }).catch(() => ({}) as Record<string, never>),
    ]);
    const e = data[id];
    if (!e) return null;
    const lang = (details[id] as { details?: { languages?: { key?: string }[] } } | undefined)?.details?.languages?.[0]?.key;
    return compact({
      source: this.name,
      title: e.title,
      subtitle: e.subtitle,
      authors: names(e.authors?.map((a) => a.name)),
      publisher: e.publishers?.[0]?.name,
      year: yearOf(e.publish_date),
      pages: pagesOf(e.number_of_pages),
      isbn,
      language: languageName(lang?.split("/").pop()),
      genres: tidySubjects(e.subjects?.map((s) => s.name)),
      cover: httpsUrl(e.cover?.large ?? e.cover?.medium),
      url: httpsUrl(e.url),
    });
  },

  async byText(query) {
    const fields = "key,title,subtitle,author_name,first_publish_year,cover_i,language,isbn,number_of_pages_median,publisher";
    const res = await getJson<{ docs?: Doc[] }>({
      url: `${BASE}/search.json?q=${encodeURIComponent(query)}&limit=10&fields=${fields}`,
    });
    return (res.docs ?? []).map((d): BookData => {
      // A result is a work with many editions. ISBN, publisher and language are only certain if there is one.
      const isbns = new Set(d.isbn?.map((i) => toIsbn13(i)).filter((i) => i)); // each is listed as ISBN-10 and 13
      const one = isbns.size === 1;
      return compact({
        source: this.name,
        title: d.title,
        subtitle: d.subtitle,
        authors: names(d.author_name),
        year: yearOf(d.first_publish_year),
        pages: pagesOf(d.number_of_pages_median),
        isbn: (one && [...isbns][0]) || undefined,
        publisher: one ? d.publisher?.[0] : undefined,
        language: d.language?.length === 1 ? languageName(d.language[0]) : undefined,
        cover: d.cover_i ? `https://covers.openlibrary.org/b/id/${d.cover_i}-L.jpg` : undefined,
        url: d.key ? BASE + d.key : undefined,
      });
    });
  },
};

/** Subjects are free-form and often include shelf codes and award lists. */
function tidySubjects(list: (string | undefined)[] | undefined): string[] | undefined {
  return names(list?.filter((s) => s && s.length < 40 && !/[:=\d]|nyt|reading level|award|accessible|protected|large type/i.test(s)))?.slice(0, 5);
}
