import { afterEach, describe, expect, it, vi } from "vitest";
import { PROVIDERS } from "../src/providers";
import { parseDr } from "../src/providers/dr";
import { parseEdition } from "../src/providers/inventaire";
import { parseProduct, parseResults } from "../src/providers/kitapyurdu";
import { pace } from "../src/providers/musicbrainz";
import type { Provider } from "../src/providers/types";
import { parseItem } from "../src/providers/upcitemdb";

pace.ms = 0;
const TR = "9789750719387";
const EAN = "0085391163725";
const provider = (id: string) => PROVIDERS.find((p) => p.id === id) as Required<Provider>;
const html = (s: string) => new DOMParser().parseFromString(s, "text/html");

/** Answers each request with the first entry whose key is part of the address. A number is an error status. */
function serve(routes: Record<string, unknown>) {
  const mock = vi.fn(async (url: string, _init?: RequestInit) => {
    const answer = Object.entries(routes).find(([k]) => url.includes(k))?.[1] ?? 404;
    if (typeof answer === "number") return new Response("", { status: answer });
    return new Response(typeof answer === "string" ? answer : JSON.stringify(answer));
  });
  vi.stubGlobal("fetch", mock);
  return mock;
}
afterEach(() => void vi.unstubAllGlobals());

describe("every source", () => {
  it.each(PROVIDERS.map((p) => [p.id]))("%s says so when it is refused or gets a page instead of data", async (id) => {
    for (const answer of [429, 403, 500, "<html><body>Just a moment...</body></html>"]) {
      serve({ "": answer });
      const { byIsbn, byBarcode, byText, kinds } = provider(id);
      const asked = [byIsbn?.(TR, "key"), byBarcode?.(EAN, "key"), ...kinds.map((k) => byText?.("nutuk", "key", k))].filter((x) => x);
      expect(asked.length).toBeGreaterThan(0);
      for (const { status } of await Promise.allSettled(asked)) expect(status).toBe("rejected");
    }
  });
});

describe("Kitapyurdu", () => {
  const row = (label: string, value: string) =>
    `<div class="ky-pd-attributes__item"><span class="ky-pd-attributes__label">${label}</span><span class="ky-pd-attributes__value">${value}</span></div>`;
  const product = (ld: string, isbn = TR) => `<link rel="canonical" href="https://www.kitapyurdu.com/kitap/hayvan-ciftligi/12.html">
    <script type="application/ld+json">{"@type":"BreadcrumbList"}</script><script type="application/ld+json">${ld}</script>
    <div class="ky-pd-heading"><h1 class="ky-pd-title"> Hayvan  Çiftliği </h1><div class="ky-pd-heading__authors"><a href="/yazar/george-orwell/1">George Orwell</a></div></div>
    ${row("Çevirmen:", '<a href="/c/1">Celâl Üster</a>, <a href="/c/2">İkinci Kişi</a>')}${row("Yayın Tarihi", "15.03.2020")}${row("ISBN", isbn)}
    ${row("Dil", "TÜRKÇE")}${row("Sayfa Sayısı", "152")}${row("Yayınevi", "Can Yayınları")}${row("Orijinal Adı", "Animal Farm")}
    <a class="ky-pd-attributes__category-item">Kitap</a><a class="ky-pd-attributes__category-item">Roman (Çeviri)</a>
    <div class="ky-pd-about__description-content"><p>Bir peri masalı</p></div>`;
  const facts = {
    source: "Kitapyurdu", title: "Hayvan Çiftliği", originalTitle: "Animal Farm", authors: ["George Orwell"], translators: ["Celâl Üster", "İkinci Kişi"], publisher: "Can Yayınları",
    year: 2020, pages: 152, isbn: TR, language: "Turkish", genres: ["Roman (Çeviri)"], description: "Bir peri masalı",
    url: "https://www.kitapyurdu.com/kitap/hayvan-ciftligi/12.html",
  };
  const card = (n: number) => `<div class="ky-product"><div class="ky-product-cover"><img src="blank.gif" data-src="//img.kitapyurdu.com/v1/getImage/fn:${n}/wh:true/wi:200"></div>
    <a class="ky-product-title" href="/kitap/k/${n}.html?ref=x">Kitap ${n}</a><div class="ky-product-author"><a>Bir Yazar</a></div><div class="ky-product-publisher">Can</div></div>`;

  it("reads a book's page, with or without usable structured data", () => {
    const ld = { "@graph": [{ "@type": ["Product", "Book"], name: "Hayvan Çiftliği", isbn: TR, numberOfPages: "152", image: { url: "https://img.kitapyurdu.com/wi:220/wh:1.jpg" }, datePublished: "2020-03-15" }] };
    expect(parseProduct(html(product(JSON.stringify(ld))))).toEqual({ ...facts, cover: "https://img.kitapyurdu.com/wi:800/wh:1.jpg" });
    expect(parseProduct(html(product('{"@type":"Book","description":"broken\n')))).toEqual(facts);
  });

  it("reads a list of results", () => {
    expect(parseResults(html(card(1) + '<div class="ky-product"></div>'))).toEqual([{
      source: "Kitapyurdu", title: "Kitap 1", authors: ["Bir Yazar"], publisher: "Can",
      cover: "https://img.kitapyurdu.com/v1/getImage/fn:1/wh:true/wi:500", url: "https://www.kitapyurdu.com/kitap/k/1.html",
    }]);
    expect(parseResults(html('<div class="empty-products-container">Sonuç yok</div>'))).toEqual([]);
  });

  it("opens the results of an ISBN search and only accepts that ISBN", async () => {
    serve({ filter_name: card(1) + card(2), "/kitap/k/1.html": product("{}", "9780306406157"), "/kitap/k/2.html": product("{}") });
    expect(await provider("kitapyurdu").byIsbn(TR, "")).toMatchObject({ isbn: TR });
    serve({ filter_name: card(1), "/kitap/k/1.html": product("{}", "9780306406157") });
    expect(await provider("kitapyurdu").byIsbn(TR, "")).toBeNull();
    serve({ filter_name: product("{}", "9780306406157") });
    expect(await provider("kitapyurdu").byIsbn(TR, "")).toBeNull();
  });

  it("only fetches details from its own site", async () => {
    const mock = serve({});
    expect(await provider("kitapyurdu").details!({ source: "Kitapyurdu", url: "https://www.kitapyurdu.com.evil.example/" }, "")).toBeNull();
    expect(mock).not.toHaveBeenCalled();
  });
});

describe("D&R", () => {
  const spec = (n: string, v: string) => ({ SpecificationAttributeName: n, Option: { ValueText: v } });
  const found = { Name: "Hayvan Çiftliği", StockCode: "0000000064552", Barcode: TR, Manufacturer: "Can Yayınları", Url: "/kitap/hayvan-ciftligi" };

  it("reads a book with its details", () => {
    const details = {
      ProductPersons: { Person: [{ FullName: "George Orwell", GroupNameCode: 1 }, { FullName: "Celâl Üster", PersonGroupName: "Çevirmen" }, { FullName: "Bir Çizer", PersonGroupName: "Çizer" }] },
      ProductSpecifications: [spec("Sayfa Sayısı", "152"), spec("Orijinal Adı", "Animal Farm"), spec("Dil", "Türkçe"), spec("İlk Baskı Yılı", "2001")],
      FullDescription: "<p>Bir peri masalı</p>",
    };
    expect(parseDr(found, details)).toEqual({
      source: "D&R", kind: "book", title: "Hayvan Çiftliği", originalTitle: "Animal Farm", authors: ["George Orwell"], translators: ["Celâl Üster"], publisher: "Can Yayınları", year: 2001, pages: 152,
      isbn: TR, language: "Turkish", description: "Bir peri masalı", cover: "https://i.dr.com.tr/cache/600x600-0/originals/0000000064552-1.jpg", url: "https://www.dr.com.tr/kitap/hayvan-ciftligi",
    });
  });

  it("copes with one person instead of a list, and with nulls", () => {
    expect(parseDr({ ...found, Persons: { Person: { Name: "George Orwell" } }, Attributes: null }).authors).toEqual(["George Orwell"]);
    expect(parseDr({ Name: null, Persons: null, StockCode: null })).toEqual({ source: "D&R", kind: "book" });
  });

  it("doesn't take the original language for the original title", () => {
    const specs = [spec("Orijinal Dili", "İngilizce"), spec("Orijinal Adı", "Animal Farm")];
    expect(parseDr(found, { ProductSpecifications: specs }).originalTitle).toBe("Animal Farm");
  });

  it("only accepts the ISBN it asked for, and keeps the result if the details fail", async () => {
    serve({ AsyncSearch: { Result: { Products: [{ ...found, Barcode: "9780306406157" }, found] } }, AsyncProductDetails: 500 });
    expect(await provider("dr").byIsbn(TR, "")).toMatchObject({ isbn: TR, publisher: "Can Yayınları" });
    serve({ AsyncSearch: { Result: { Products: [{ ...found, Barcode: "9780306406157" }] } } });
    expect(await provider("dr").byIsbn(TR, "")).toBeNull();
  });
});

describe("Google Books", () => {
  const volume = (id: string, extra = {}) => ({
    volumeInfo: { title: "Emma", language: "en", industryIdentifiers: [{ type: "ISBN_13", identifier: id }], ...extra },
  });
  it("skips books with another ISBN", async () => {
    const right = volume("9780306406157", { imageLinks: { thumbnail: "http://books.google.com/c?id=1&edge=curl&source=gbs" }, categories: ["Fiction / General"], publishedDate: "2003-05" });
    serve({ googleapis: { items: [volume(TR), right] } });
    expect(await provider("google").byIsbn("9780306406157", "")).toEqual({
      source: "Google Books", title: "Emma", isbn: "9780306406157", language: "English", year: 2003, genres: ["Fiction", "General"], cover: "https://books.google.com/c?id=1&source=gbs",
    });
  });
  it("finds nothing when the answer has no items", async () => {
    serve({ googleapis: { totalItems: 0 } });
    expect(await provider("google").byIsbn(TR, "")).toBeNull();
    expect(await provider("google").byText("x", "", "book")).toEqual([]);
  });
});

describe("Open Library", () => {
  // Shortened from real answers.
  const data = { [`ISBN:${TR}`]: {
    url: "http://openlibrary.org/books/OL25686680M/x", title: "Hayvan Çiftliği", subtitle: "Bir Peri Masalı", authors: [{ name: "George Orwell" }], number_of_pages: 152,
    publishers: [{ name: "Can Yayınları" }], publish_date: "2001", subjects: [{ name: "Fiction" }, { name: "Reading Level-Grade 11" }, { name: "award:nobel=1" }, { name: "fiction" }],
  } };
  const book = {
    source: "Open Library", title: "Hayvan Çiftliği", subtitle: "Bir Peri Masalı", authors: ["George Orwell"], publisher: "Can Yayınları", year: 2001, pages: 152, isbn: TR,
    genres: ["Fiction"], url: "https://openlibrary.org/books/OL25686680M/x",
  };
  it("reads a book, and still does if the language request fails", async () => {
    serve({ "jscmd=data": data, "jscmd=details": { [`ISBN:${TR}`]: { details: { languages: [{ key: "/languages/tur" }] } } } });
    expect(await provider("openlibrary").byIsbn(TR, "")).toEqual({ ...book, language: "Turkish" });
    serve({ "jscmd=data": data, "jscmd=details": 500 });
    expect(await provider("openlibrary").byIsbn(TR, "")).toEqual(book);
    serve({ "jscmd=": {} });
    expect(await provider("openlibrary").byIsbn(TR, "")).toBeNull();
  });
  it("gives a search result an ISBN only if there is one edition", async () => {
    // One edition is often listed with both forms of its ISBN.
    const one = { key: "/works/OL26405671W", title: "SAATLERİ AYARLAMA ENSTITUSU", isbn: ["9759955768", "9789759955762"], publisher: ["Dergâh Yayınları"], language: ["tur"] };
    const many = { key: "/works/OL19704278W", title: "The time regulation institute", isbn: ["0141195754", "9780143106739", "0143106732", "9780141195759"], publisher: ["Penguin Books"] };
    serve({ "search.json": { docs: [one, many, { title: "No ISBN" }] } });
    const [a, b, c] = await provider("openlibrary").byText("saatleri", "", "book");
    expect([b.isbn, b.publisher, c.isbn]).toEqual([undefined, undefined, undefined]);
    expect(a).toMatchObject({ isbn: "9789759955762", publisher: "Dergâh Yayınları", language: "Turkish" });
  });
});

describe("Hardcover", () => {
  const book = (id: number, extra = {}) => ({
    id, title: `Book ${id}`, slug: `book-${id}`, description: null, pages: 300, release_year: 1999, image: null, cached_tags: { Genre: [{ tag: "Classics" }] },
    contributions: [{ contribution: null, author: { name: "Jane Austen" } }, { contribution: "Translator", author: { name: "Hamdi Koç" } }, { contribution: "Narrator", author: { name: "X" } }], ...extra,
  });
  it("prefers the edition's facts and separates translators from authors", async () => {
    const mock = serve({ graphql: { data: { editions: [{ title: "Emma", isbn_13: TR, pages: 480, release_date: "2010-01-01", publisher: null, language: { language: "Turkish" }, image: null, book: book(1) }] } } });
    expect(await provider("hardcover").byIsbn(TR, "abc")).toEqual({
      source: "Hardcover", title: "Emma", authors: ["Jane Austen"], translators: ["Hamdi Koç"], year: 2010, pages: 480, isbn: TR, language: "Turkish", genres: ["Classics"], url: "https://hardcover.app/books/book-1",
    });
    expect(new Headers(mock.mock.calls[0][1]?.headers).get("Authorization")).toBe("Bearer abc");
  });
  it("keeps the order of the search", async () => {
    vi.stubGlobal("fetch", async (_: string, init: RequestInit) =>
      new Response(JSON.stringify({ data: String(init.body).includes("search(") ? { search: { ids: ["7", "3"] } } : { books: [book(3), book(7, { default_physical_edition: null })] } })));
    expect((await provider("hardcover").byText("x", "k", "book")).map((b) => b.title)).toEqual(["Book 7", "Book 3"]);
  });
  it("passes on the reason when a request is refused", async () => {
    serve({ graphql: { errors: [{ message: "Malformed Authorization header" }] } });
    await expect(provider("hardcover").byIsbn(TR, "abc")).rejects.toThrow("Malformed Authorization header");
  });
});

describe("Inventaire", () => {
  it("follows the links from the edition to its work, people and publisher", () => {
    const all = {
      "wd:Q1": { type: "human", labels: { en: "George Orwell" } },
      "inv:2": { type: "human", labels: { tr: "Celâl Üster" } },
      "wd:Q3": { type: "publisher", labels: { fromclaims: "Can Yayınları" } },
      "wd:Q4": { type: "work", claims: { "wdt:P50": ["wd:Q1", "wd:Q404"] } },
      [`isbn:${TR}`]: {
        type: "edition", image: { url: "/img/entities/abc" },
        claims: { "wdt:P1476": ["Hayvan Çiftliği"], "wdt:P629": ["wd:Q4"], "wdt:P655": ["inv:2"], "wdt:P123": ["wd:Q3"], "wdt:P407": ["wd:Q256"], "wdt:P577": ["2001"], "wdt:P1104": [152] },
      },
    };
    expect(parseEdition(TR, all)).toEqual({
      source: "Inventaire", title: "Hayvan Çiftliği", authors: ["George Orwell"], translators: ["Celâl Üster"], publisher: "Can Yayınları", year: 2001, pages: 152, isbn: TR,
      language: "Turkish", cover: "https://inventaire.io/img/entities/abc", url: `https://inventaire.io/entity/isbn:${TR}`,
    });
    expect(parseEdition(TR, {})).toBeNull();
    expect(parseEdition(TR, { [`isbn:${TR}`]: { type: "edition" } })).toMatchObject({ isbn: TR });
  });
});

describe("TMDB", () => {
  const film = { id: 603, title: "Matrix", original_title: "The Matrix", release_date: "1999-03-31", poster_path: "/x.jpg", original_language: "en", overview: "Neo." };
  it("reads search results and fills in the rest from the film's own page", async () => {
    const mock = serve({ "search/movie": { results: [film] }, "movie/603?": {
      ...film, runtime: 136, genres: [{ name: "Aksiyon" }], production_companies: [{ name: "Village Roadshow" }],
      credits: { cast: [{ name: "Keanu Reeves" }], crew: [{ name: "Bill Pope", job: "Director of Photography" }, { name: "Lana Wachowski", job: "Director" }] },
    } });
    const [hit] = await provider("tmdb").byText("matrix", "short", "movie");
    expect(await provider("tmdb").details(hit, "x".repeat(200))).toEqual({
      source: "TMDB", kind: "movie", title: "Matrix", originalTitle: "The Matrix", authors: ["Lana Wachowski"], cast: ["Keanu Reeves"], publisher: "Village Roadshow", year: 1999,
      minutes: 136, language: "English", genres: ["Aksiyon"], description: "Neo.", cover: "https://image.tmdb.org/t/p/w500/x.jpg", url: "https://www.themoviedb.org/movie/603",
    });
    expect(mock.mock.calls[0][0]).toContain("api_key=short");
    expect(mock.mock.calls[1][0]).not.toContain("xxx"); // the long kind goes in a header
    expect(await provider("tmdb").details({ source: "TMDB", url: "https://evil.example/" }, "k")).toBeNull();
  });
});

describe("Wikidata", () => {
  const claim = (value: unknown) => ({ mainsnak: { datavalue: { value } } });
  it("adds names, posters and descriptions, and copes with films that lack them", async () => {
    const film = {
      id: "Q1", labels: { en: { value: "The Matrix" } }, sitelinks: { enwiki: { title: "The Matrix (film)" } },
      claims: { P57: [claim({ id: "Q9" })], P577: [claim({ time: "+2000-01-01T00:00:00Z" }), claim({ time: "+1999-03-31T00:00:00Z" })], P2047: [claim({ amount: "+136" })], P1476: [claim({ text: "The Matrix" })] },
    };
    serve({
      "list=search": { query: { search: [{ title: "Q2" }, { title: "Q1" }] } },
      "ids=Q2|Q1": { entities: { Q1: film, Q2: { id: "Q2", labels: { tr: { value: "Babam ve Oğlum" } }, claims: { P57: [{ mainsnak: {} }] } } } },
      "ids=Q9": { entities: { Q9: { id: "Q9", labels: { mul: { value: "Lana Wachowski" } } } } },
      "en.wikipedia": { query: { pages: { 1: { title: "The Matrix (film)", extract: "A film.\nMore.", thumbnail: { source: "https://upload.wikimedia.org/m.jpg" } } } } },
    });
    const [tr, en] = await provider("wikidata").byText("matrix", "", "movie");
    expect(tr).toEqual({ source: "Wikidata", kind: "movie", title: "Babam ve Oğlum", url: "https://www.wikidata.org/wiki/Q2" });
    // The original title is only worth a property when it is another one.
    expect(en).toEqual({
      source: "Wikidata", kind: "movie", title: "The Matrix", authors: ["Lana Wachowski"], year: 1999, minutes: 136, description: "A film.",
      cover: "https://upload.wikimedia.org/m.jpg", url: "https://www.wikidata.org/wiki/Q1",
    });
  });
});

describe("UPCitemdb", () => {
  const item = (title: string, category: string) => parseItem({ title, category }, EAN);
  it("reads films and albums", () => {
    expect(item("The Matrix (2-Disc Special Edition) [Blu-ray] (1999)", "Media > DVDs & Videos")).toEqual({
      source: "UPCitemdb", kind: "movie", title: "The Matrix", format: "Blu-ray", discs: 2, edition: "Special Edition", year: 1999, barcode: EAN,
    });
    expect(item("Pink Floyd - The Wall (2 CD)", "Media > Music & Sound Recordings")).toMatchObject({ kind: "music", title: "Pink Floyd - The Wall", format: "CD", discs: 2 });
  });
  it.each([
    ["Instant Coffee 200 g", "Food, Beverages & Tobacco"],
    ["Halo 3 - Xbox 360", "Software > Video Game Software"],
    ["Acoustic Guitar Strings", "Arts & Entertainment > Hobbies & Creative Arts > Musical Instrument Accessories"],
  ])("leaves out %s", (title, category) => expect(item(title, category)).toBeNull());
});

describe("MusicBrainz", () => {
  const id = "0da580f2-6768-498f-af9d-2becaddf15e0";
  it("finds an American barcode in both forms, and counts discs and tracks", async () => {
    const mock = serve({ "release?query": { releases: [{ id }] }, [`release/${id}`]: {
      id, title: "The Wall", date: "1994", barcode: "085391163725", "artist-credit": [{ name: "Pink Floyd" }], "label-info": [{ label: null }, { label: { name: "EMI" } }],
      "release-group": { "first-release-date": "1979-11-30" }, media: [{ format: "CD", tracks: [{ title: "In the Flesh?" }] }, { format: "CD", tracks: [{ title: "Hey You" }] }],
    } });
    expect(await provider("musicbrainz").byBarcode(EAN, "")).toMatchObject({
      kind: "music", title: "The Wall", authors: ["Pink Floyd"], publisher: "EMI", year: 1979, barcode: EAN, format: "CD", discs: 2, tracks: ["In the Flesh?", "Hey You"],
    });
    expect(decodeURIComponent(mock.mock.calls[0][0])).toContain("(0085391163725 OR 085391163725)");
  });
  it.each(["Dune: Part Two", "AC/DC", "Hits (Live"])("doesn't let %s be read as a search command", async (name) => {
    // Its search uses Lucene, where "Dune:" means a field, / starts a pattern and ( must be closed. dismax=true turns that off.
    const mock = serve({ "release?query": { releases: [] } });
    await provider("musicbrainz").byText(name, "", "music");
    const { searchParams } = new URL(mock.mock.calls[0][0]);
    expect(searchParams.get("dismax") === "true" || !/(^|[^\\])[:/(]/.test(searchParams.get("query")!)).toBe(true);
  });
});

describe("Deezer", () => {
  it("tries both forms of a barcode, and reads the album", async () => {
    const wall = { id: 5, title: "The Wall", upc: "085391163725", label: "EMI", duration: 4860, release_date: "1979-11-30", cover_xl: "https://cdn.example/x.jpg", artist: { name: "Pink Floyd" }, tracks: { data: [{ title: "Hey You" }] } };
    const unknown = { error: { type: "DataException", message: "no data", code: 800 } };
    serve({ "upc:0085391163725": wall, "upc:085391163725": unknown });
    expect(await provider("deezer").byBarcode(EAN, "")).toEqual({
      source: "Deezer", kind: "music", title: "The Wall", authors: ["Pink Floyd"], publisher: "EMI", year: 1979, minutes: 81, barcode: EAN, tracks: ["Hey You"],
      cover: "https://cdn.example/x.jpg", url: "https://www.deezer.com/album/5",
    });
    serve({ "": unknown });
    expect(await provider("deezer").byBarcode(EAN, "")).toBeNull();
  });
  it("says so when there were too many requests, which it answers like a normal page", async () => {
    serve({ "": { error: { type: "Exception", message: "Quota limit exceeded", code: 4 } } });
    await expect(provider("deezer").byText("the wall", "", "music")).rejects.toThrow();
    await expect(provider("deezer").byBarcode(EAN, "")).rejects.toThrow();
  });
});

describe("Apple", () => {
  it("only takes albums for music", async () => {
    serve({ itunes: { results: [
      { wrapperType: "artist", artistName: "Queen" },
      { wrapperType: "collection", collectionName: "Greatest Hits", artistName: "Earth, Wind & Fire", releaseDate: "1978-11-17", artworkUrl100: "https://a.example/100x100bb.jpg", primaryGenreName: "R&B" },
    ] } });
    expect(await provider("apple").byBarcode(EAN, "")).toEqual({
      source: "Apple", kind: "music", title: "Greatest Hits", authors: ["Earth, Wind & Fire"], year: 1978, genres: ["R&B"], cover: "https://a.example/600x600bb.jpg", barcode: EAN,
    });
  });
});
