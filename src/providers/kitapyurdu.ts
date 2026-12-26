import { BookData, compact, fold, htmlToText, httpsUrl, languageName, names, pagesOf, toIsbn13, yearOf } from "../book";
import { getText } from "../http";
import type { Provider } from "./types";
import { t } from "../words";

// Kitapyurdu has no public API, so this reads its web pages. The page
// structure was learned from the Kitap plugin (MIT, github.com/m24ih/obsidian-kitap).
const BASE = "https://www.kitapyurdu.com";
const page = async (url: string) =>
  new DOMParser().parseFromString(await getText({ url, headers: { "Accept-Language": "tr-TR,tr;q=0.9" } }), "text/html");
const searchPage = (q: string) => page(`${BASE}/index.php?route=product/list&filter_name=${encodeURIComponent(q)}`);
const textOf = (el: Element | null | undefined) => el?.textContent?.replace(/\s+/g, " ").trim() || undefined;

export const kitapyurdu: Provider = {
  id: "kitapyurdu",
  name: "Kitapyurdu",
  kinds: ["book"],
  about: "Turkish bookstore, no key. Reads its website, so it can break.",
  turkish: true,

  async byIsbn(isbn) {
    const doc = await searchPage(isbn);
    // A single hit can open the book's own page straight away.
    const direct = parseProduct(doc);
    if (direct) return direct.isbn === isbn ? direct : null;
    for (const hit of parseResults(doc).slice(0, 2)) {
      const book = hit.url ? parseProduct(await page(hit.url)) : null;
      if (book?.isbn === isbn) return book;
    }
    return null;
  },
  async byText(query) {
    const doc = await searchPage(query);
    const direct = parseProduct(doc);
    return direct ? [direct] : parseResults(doc).slice(0, 10);
  },
  details: async (book) => (book.url?.startsWith(`${BASE}/`) ? parseProduct(await page(book.url)) : null),
};

export function parseResults(doc: Document): BookData[] {
  const cards = Array.from(doc.querySelectorAll(".ky-product"));
  if (!cards.length && !textOf(doc.querySelector(".empty-products-container"))) throw new Error(t("The website has changed or refused access"));
  if (textOf(doc.querySelector(".empty-products-container"))) return [];
  return cards
    .map((card) => {
      const link = card.querySelector(".ky-product-title");
      const href = (link?.getAttribute("href") ?? card.querySelector("a[href*='/kitap/']")?.getAttribute("href"))?.split(/[?#]/)[0];
      const img = card.querySelector(".ky-product-cover img");
      return compact({
        source: kitapyurdu.name,
        title: textOf(link),
        authors: linkNames(card.querySelector(".ky-product-author")),
        publisher: textOf(card.querySelector(".ky-product-publisher")),
        cover: httpsUrl(img?.getAttribute("data-src") ?? img?.getAttribute("src"))?.replace(/wi:\d+/, "wi:500"),
        url: href ? httpsUrl(href.startsWith("http") ? href : `${BASE}/${href.replace(/^\//, "")}`) : undefined,
      });
    })
    .filter((b) => b.title);
}

/** Reads a book's own page, or returns null if this is some other page. */
export function parseProduct(doc: Document): BookData | null {
  const heading = textOf(doc.querySelector("h1.ky-pd-title, .ky-pd-heading h1"));
  if (!heading) return null;
  const ld = jsonLd(doc);
  const rows = Array.from(doc.querySelectorAll(".ky-pd-attributes__item")).map((row) => ({
    label: fold(textOf(row.querySelector(".ky-pd-attributes__label")) ?? ""),
    value: row.querySelector(".ky-pd-attributes__value"),
  }));
  const row = (label: string) => rows.find((r) => r.label.startsWith(label))?.value;
  const image = ld.image as string | { url?: string } | undefined;
  return compact({
    source: kitapyurdu.name,
    title: str(ld.name) ?? heading,
    originalTitle: textOf(row("orijinal ad")),
    authors: names(Array.from(doc.querySelectorAll(".ky-pd-heading__authors a[href*='/yazar/']")).map((a) => textOf(a))),
    translators: linkNames(row("cevirmen")),
    publisher: str((ld.publisher as { name?: string } | undefined)?.name) ?? textOf(row("yayin ev") ?? row("yayinev")),
    year: yearOf(ld.datePublished) ?? yearOf(textOf(row("yayin tarihi"))),
    pages: pagesOf(ld.numberOfPages) ?? pagesOf(textOf(row("sayfa"))),
    isbn: toIsbn13(str(ld.isbn)) ?? toIsbn13(textOf(row("isbn"))) ?? undefined,
    language: languageName(textOf(row("dil")) ?? str(ld.inLanguage)),
    genres: names(Array.from(doc.querySelectorAll(".ky-pd-attributes__category-item")).map((e) => textOf(e)).filter((t) => t && fold(t) !== "kitap")),
    description: htmlToText(str(ld.description)) ?? textOf(doc.querySelector(".ky-pd-about__description-content")),
    cover: httpsUrl((typeof image === "string" ? image : image?.url) ?? doc.querySelector("meta[property='og:image']")?.getAttribute("content"))?.replace(/\/(wi|mh):\d+\//, "/wi:800/"),
    url: httpsUrl(ld.url) ?? httpsUrl(doc.querySelector("link[rel=canonical]")?.getAttribute("href")),
  });
}

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "") || undefined;

function linkNames(el: Element | null | undefined): string[] | undefined {
  const links = Array.from(el?.querySelectorAll("a") ?? []).map((a) => textOf(a));
  return names(links.length ? links : textOf(el)?.split(","));
}

function jsonLd(doc: Document): Record<string, unknown> {
  for (const script of Array.from(doc.querySelectorAll('script[type="application/ld+json"]'))) {
    try {
      const data = JSON.parse(script.textContent ?? "") as Record<string, unknown> | unknown[];
      const nodes = (Array.isArray(data) ? data : Array.isArray(data["@graph"]) ? data["@graph"] : [data]) as Record<string, unknown>[];
      const book = nodes.find((n) => [n?.["@type"]].flat().includes("Book"));
      if (book) return book;
    } catch {
      // Skip blocks that aren't valid JSON.
    }
  }
  return {};
}
