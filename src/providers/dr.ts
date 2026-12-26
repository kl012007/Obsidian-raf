import { BookData, compact, fold, htmlToText, httpsUrl, languageName, names, pagesOf, toEan13, toIsbn13, yearOf } from "../book";
import { postJson } from "../http";
import { bareTitle, Kind, packaging } from "../kinds";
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
  kinds: ["book", "music"],
  about: "Turkish store, no key. Reads its website, so it can break.",
  turkish: true,

  async byIsbn(isbn) {
    const hit = (await search(isbn, "book")).find((p) => toIsbn13(str(p.Barcode)) === isbn);
    return hit ? full(hit, "book") : null;
  },
  async byBarcode(ean) {
    const hit = (await search(ean, "music")).find((p) => toEan13(str(p.Barcode)) === ean);
    return hit ? full(hit, "music") : null;
  },
  byText: async (query, _key, kind) => (await search(query, kind)).slice(0, 10).map((p) => parseDr(p, {}, kind)),
  async details(book) {
    if (book.isbn) return this.byIsbn?.(book.isbn, "") ?? null;
    return book.barcode ? (this.byBarcode?.(book.barcode, "") ?? null) : null;
  },
};

async function search(q: string, kind: Kind): Promise<Loose[]> {
  const res = await postJson<Loose>(`${BASE}/Catalog/AsyncSearch`, {
    Q: q, Page: 1, PageSize: 40, SortType: 1, SortOrder: 1, ShowNotForSale: true,
  });
  const box = (res.Result ?? res.data ?? res) as Loose;
  // The store sells everything and doesn't filter by itself.
  return list(box.Products).filter((p) => (kind === "music") === isMusic(p) && !isOther(p));
}

const isMusic = (p: Loose) => p.TopCategoryName === "Müzik" || /^\/m[uü]zik\//i.test(str(p.Url) ?? "");
/** Toys, stationery and so on. Not every product says what it is. */
const isOther = (p: Loose) => !!str(p.TopCategoryName) && !/^(kitap|e-kitap|müzik)$/i.test(str(p.TopCategoryName) ?? "");

async function full(product: Loose, kind: Kind): Promise<BookData> {
  const code = str(product.StockCode);
  const res = code ? await postJson<Loose>(`${BASE}/Product/AsyncProductDetails`, { code, bookId: "" }).catch(() => ({}) as Loose) : {};
  return parseDr(product, (res.data ?? res.Data ?? res.Result ?? {}) as Loose, kind);
}

export function parseDr(product: Loose, details: Loose = {}, kind: Kind = "book"): BookData {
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
  const attr = (label: RegExp) => {
    for (const a of attrs) {
      const name = fold(str(a.SpecificationAttributeName ?? a.Name ?? a.Key ?? a.Text) ?? "");
      if (!label.test(name)) continue;
      const option = list(a.Option ?? a.Options ?? a.Values)[0];
      const value = str(a.ValueRaw) ?? str(a.Value) ?? str(option?.ValueText ?? option?.Text ?? option?.Value ?? option?.Name);
      if (value) return value;
    }
    return undefined;
  };
  const code = str(product.StockCode);
  const link = str(details.Url) ?? str(product.Url);
  const name = str(details.ProductName) ?? str(product.Name);
  const music = kind === "music";
  const pack = music ? packaging(name ?? "") : {};
  // An album with a bonus DVD is still an album.
  const media = music ? packaging(str(product.MediaType) ?? "").format : undefined;
  if (media && media !== "DVD") pack.format = media;

  return compact({
    source: dr.name,
    kind,
    title: music && name ? bareTitle(name) : name,
    ...pack,
    originalTitle: attr(/^orijinal ad|^ozgun ad/),
    authors: who("author") ?? (music ? names([str(product.PersonName)]) : undefined),
    translators: who("translator"),
    publisher: str(details.PublisherName) ?? str(product.Manufacturer) ?? str(product.PublisherName) ?? str(product.BrandName),
    year: yearOf(attr(/(baski|basim|yayin) (yili|tarihi)/)),
    pages: pagesOf(attr(/sayfa/)),
    isbn: toIsbn13(str(details.Barcode)) ?? toIsbn13(str(product.Barcode)) ?? undefined,
    barcode: music ? (toEan13(str(product.Barcode)) ?? undefined) : undefined,
    language: languageName(attr(/^dili?$|(baski|basim|yayin) dili/)),
    genres: names(attr(/^(alt )?kategori( adi)?$|^turu?$/)?.split(/[/>,]/)),
    description: htmlToText(str(details.FullDescription) ?? str(details.Description) ?? str(details.ShortDescription)),
    cover: code ? `https://i.dr.com.tr/cache/600x600-0/originals/${code}-1.jpg` : httpsUrl(product.ImageUrl),
    url: link ? httpsUrl(link.startsWith("http") ? link : `${BASE}/${link.replace(/^\//, "")}`) : undefined,
  });
}
