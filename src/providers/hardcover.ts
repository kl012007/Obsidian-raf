import { BookData, compact, httpsUrl, languageName, names, pagesOf, toIsbn13, yearOf } from "../book";
import { postJson } from "../http";
import type { Provider } from "./types";
import { t } from "../words";

interface Edition {
  title?: string;
  isbn_13?: string;
  pages?: number;
  release_date?: string;
  publisher?: { name?: string };
  language?: { language?: string };
  image?: { url?: string };
}
interface Book {
  id: number;
  title?: string;
  slug?: string;
  description?: string;
  pages?: number;
  release_year?: number;
  image?: { url?: string };
  contributions?: { contribution?: string | null; author?: { name?: string } }[];
  cached_tags?: { Genre?: { tag?: string }[] };
  default_physical_edition?: Edition;
}

const BOOK = `id title slug description pages release_year image { url } cached_tags
  contributions { contribution author { name } }`;
const EDITION = "title isbn_13 pages release_date publisher { name } language { language } image { url }";

async function query<T>(key: string, text: string, variables: Record<string, unknown>): Promise<T> {
  const res = await postJson<{ data?: T; errors?: { message: string }[] }>(
    "https://api.hardcover.app/v1/graphql",
    { query: text, variables },
    { Authorization: /^bearer /i.test(key) ? key : `Bearer ${key}` }
  );
  if (!res.data) throw new Error(res.errors?.[0]?.message ?? t("Unexpected answer"));
  return res.data;
}

export const hardcover: Provider = {
  id: "hardcover",
  name: "Hardcover",
  kinds: ["book"],
  about: "Community catalogue, strong for English.",
  key: { required: true, help: "Free account. Copy the token from Settings → Hardcover API.", url: "https://hardcover.app/account/api" },

  async byIsbn(isbn, key) {
    const { editions } = await query<{ editions?: (Edition & { book?: Book })[] }>(
      key,
      `query ($isbn: String!) { editions(where: { isbn_13: { _eq: $isbn } }, limit: 1) { ${EDITION} book { ${BOOK} } } }`,
      { isbn }
    );
    const e = editions?.[0];
    return e?.book ? { ...toBook(e.book, e), isbn } : null;
  },

  async byText(text, key) {
    const { search } = await query<{ search?: { ids?: unknown[] } }>(
      key,
      `query ($q: String!) { search(query: $q, query_type: "Book", per_page: 10, page: 1) { ids } }`,
      { q: text }
    );
    const ids = (search?.ids ?? []).map(Number).filter(Number.isInteger);
    if (!ids.length) return [];
    const { books } = await query<{ books?: Book[] }>(
      key,
      `query ($ids: [Int!]!) { books(where: { id: { _in: $ids } }) { ${BOOK} default_physical_edition { ${EDITION} } } }`,
      { ids }
    );
    return (books ?? []).sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id)).map((b) => toBook(b, b.default_physical_edition));
  },
};

function toBook(b: Book, e?: Edition): BookData {
  const people = b.contributions ?? [];
  const translators = people.filter((c) => /translat/i.test(c.contribution ?? ""));
  return compact({
    source: hardcover.name,
    title: e?.title ?? b.title,
    authors: names(people.filter((c) => !c.contribution || /^author$/i.test(c.contribution)).map((c) => c.author?.name)),
    translators: names(translators.map((c) => c.author?.name)),
    publisher: e?.publisher?.name,
    year: yearOf(e?.release_date) ?? yearOf(b.release_year),
    pages: pagesOf(e?.pages) ?? pagesOf(b.pages),
    isbn: toIsbn13(e?.isbn_13) ?? undefined,
    language: languageName(e?.language?.language),
    genres: names(b.cached_tags?.Genre?.map((g) => g.tag))?.slice(0, 5),
    description: b.description,
    cover: httpsUrl(e?.image?.url) ?? httpsUrl(b.image?.url),
    url: b.slug ? `https://hardcover.app/books/${b.slug}` : undefined,
  });
}
