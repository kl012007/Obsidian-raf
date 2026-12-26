import { BookData, compact, fold, htmlToText, httpsUrl, languageName, names, pagesOf, toIsbn13, yearOf } from "../book";
import { postJson } from "../http";
import type { Provider } from "./types";

// D&R has no public API. These are the addresses its own website uses, as
// worked out by the Kitap plugin (MIT, github.com/m24ih/obsidian-kitap).
const BASE = "https://www.dr.com.tr";

type Loose = Record<string, unknown>;
const str = (v: unknown) => (typeof v === "string" || typeof v === "number" ? String(v).trim() : "") || undefined;
const list = (v: unknown): Loose[] => (Array.isArray(v) ? v : v ? [v] : []).filter((x): x is Loose => !!x && typeof x === "object");

export const dr: Provider = {
  id: "dr",
  name: "D&R",
  about: "Turkish bookstore, no key. Reads its website, so it can break.",
  turkish: true,

  async byIsbn(isbn) {
    const hit = (await search(isbn)).find((p) => toIsbn13(str(p.Barcode)) === isbn);
    return hit ? full(hit) : null;
  },
  byText: async (query) => (await search(query)).slice(0, 10).map((p) => parseDr(p)),
  async details(book) {
    return book.isbn ? this.byIsbn(book.isbn, "") : null;
  },
};

async function search(q: string): Promise<Loose[]> {
  const res = await postJson<Loose>(`${BASE}/Catalog/AsyncSearch`, {
    Q: q, Page: 1, PageSize: 20, SortType: 1, SortOrder: 1, ShowNotForSale: true, CategoryId: 10001,
  });
  const box = (res.Result ?? res.data ?? res) as Loose;
  return list(box.Products);
}

async function full(product: Loose): Promise<BookData> {
  const code = str(product.StockCode);
  const res = code ? await postJson<Loose>(`${BASE}/Product/AsyncProductDetails`, { code, bookId: "" }).catch(() => ({}) as Loose) : {};
  return parseDr(product, (res.data ?? res.Data ?? res.Result ?? {}) as Loose);
}

export function parseDr(product: Loose, details: Loose = {}): BookData {
  const wrapped = (details.ProductPersons ?? product.Persons) as Loose | Loose[] | undefined;
  const people = Array.isArray(wrapped) ? list(wrapped) : list(wrapped?.Person ?? wrapped?.Persons ?? wrapped?.ProductPerson ?? wrapped?.ProductPersons);
  const role = (p: Loose) => {
    const code = Number(p.GroupNameCode ?? p.GroupCode);
    const group = fold(str(p.PersonGroupName ?? p.Group ?? p.Role) ?? "");
    if (code === 1 || group.includes("yazar")) return "author";
    if (code === 2 || group.includes("cevirmen")) return "translator";
    return group || code ? "other" : "author";
  };
  const who = (r: string) => names(people.filter((p) => role(p) === r).map((p) => str(p.FullName ?? p.Name ?? p.PersonName)));

  const attrs = [product.Attributes, product.ProductSpecifications, details.ProductSpecifications, details.Attributes].flatMap(list);
  const attr = (...labels: string[]) => {
    for (const a of attrs) {
      const name = fold(str(a.SpecificationAttributeName ?? a.Name ?? a.Key ?? a.Text) ?? "");
      if (!labels.some((l) => name.includes(l)) || (!labels.includes("orijinal") && name.includes("orijinal"))) continue;
      const option = list(a.Option ?? a.Options ?? a.Values)[0];
      const value = str(a.ValueRaw) ?? str(a.Value) ?? str(option?.ValueText ?? option?.Text ?? option?.Value ?? option?.Name);
      if (value) return value;
    }
    return undefined;
  };
  const code = str(product.StockCode);
  const link = str(details.Url) ?? str(product.Url);

  return compact({
    source: dr.name,
    title: str(details.ProductName) ?? str(product.Name),
    originalTitle: attr("orijinal"),
    authors: who("author"),
    translators: who("translator"),
    publisher: str(details.PublisherName) ?? str(product.Manufacturer) ?? str(product.PublisherName) ?? str(product.BrandName),
    year: yearOf(attr("baski yili", "basim yili", "yayin tarihi", "yayin yili", "baski tarihi", "basim tarihi")),
    pages: pagesOf(attr("sayfa")),
    isbn: toIsbn13(str(details.Barcode)) ?? toIsbn13(str(product.Barcode)) ?? undefined,
    language: languageName(attr("dil")),
    genres: names(attr("kategori", "tur")?.split(/[/>,]/)),
    description: htmlToText(str(details.FullDescription) ?? str(details.Description) ?? str(details.ShortDescription)),
    cover: code ? `https://i.dr.com.tr/cache/600x600-0/originals/${code}-1.jpg` : httpsUrl(product.ImageUrl),
    url: link ? httpsUrl(link.startsWith("http") ? link : `${BASE}/${link.replace(/^\//, "")}`) : undefined,
  });
}
