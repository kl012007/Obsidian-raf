import { afterEach, describe, expect, it, vi } from "vitest";
import type { BookData } from "../src/book";
import { completeHit, lookupBarcode, lookupIsbn, LookupOptions, normalizeSources, ranked, searchText } from "../src/lookup";
import { PROVIDERS } from "../src/providers";

const TR = "9789750719387";
const EN = "9780306406157";
const provider = (id: string) => PROVIDERS.find((p) => p.id === id)!;
const b = (id: string, x: Partial<BookData>): BookData => ({ source: provider(id).name, ...x });
const options = (ids: string[], extra: Partial<LookupOptions> = {}): LookupOptions => ({
  sources: { ...normalizeSources(null), book: ids.map((id) => ({ id, on: true })) },
  smartTurkish: true,
  keyFor: () => "",
  ...extra,
});
/** Makes a source answer every text search with these books. */
const answers = (id: string, books: Partial<BookData>[]) => vi.spyOn(provider(id), "byText").mockResolvedValue(books.map((x) => b(id, x)));
const knows = (id: string, book: Partial<BookData> | null) => vi.spyOn(provider(id), "byIsbn").mockResolvedValue(book && b(id, book));

afterEach(() => void vi.restoreAllMocks());

describe("the order of sources", () => {
  it("survives saved settings from another version or a damaged file", () => {
    const usual = normalizeSources(null);
    expect(usual.movie.map((x) => x.id)).toEqual(["tmdb", "wikidata", "upcitemdb"]);
    const { book } = normalizeSources({ book: [{ id: "google", on: false }, { id: "gone", on: true }, null, { id: "tmdb" }, { id: "google", on: true }, { id: "dr" }] });
    expect(book).toEqual([{ id: "google", on: false }, { id: "dr", on: true }, ...usual.book.filter((x) => x.id !== "google" && x.id !== "dr")]);
    for (const junk of [undefined, null, "x", [], {}, { book: 1, movie: null }]) expect(normalizeSources(junk)).toEqual(usual);
  });

  it("puts Turkish stores last only for foreign books, and only if asked", () => {
    const o = options(["dr", "google", "kitapyurdu"]);
    const ids = (isbn?: string, opts = o) => ranked(opts, "book", isbn).map((p) => p.id);
    expect(ids(TR)).toEqual(["dr", "google", "kitapyurdu"]);
    expect(ids(EN)).toEqual(["google", "dr", "kitapyurdu"]);
    expect(ids()).toEqual(["dr", "google", "kitapyurdu"]);
    expect(ids(EN, { ...o, smartTurkish: false })).toEqual(["dr", "google", "kitapyurdu"]);
  });
});

describe("looking up an ISBN", () => {
  it("combines by rank whatever order the answers come in, and reports on every source", async () => {
    vi.spyOn(provider("google"), "byIsbn").mockImplementation(() => new Promise((r) => setTimeout(() => r(b("google", { title: "First", pages: 10 })), 15)));
    knows("openlibrary", { title: "Second", publisher: "Can" });
    knows("inventaire", null);
    vi.spyOn(provider("apple"), "byIsbn").mockRejectedValue(new Error("Error 500"));
    const { book, from, report } = await lookupIsbn(EN, options(["google", "openlibrary", "inventaire", "apple", "hardcover"]));
    expect(book).toEqual({ source: "Google Books, Open Library", title: "First", pages: 10, publisher: "Can", isbn: EN });
    expect(from).toMatchObject({ title: "Google Books", publisher: "Open Library" });
    expect(report.map((r) => r.state)).toEqual(["found", "found", "nothing", "failed", "needs key"]);
  });

  it("gives a book without a title when nobody knows it", async () => {
    knows("google", null);
    expect((await lookupIsbn(EN, options(["google"]))).book).toEqual({ source: "", isbn: EN });
  });
});

describe("searching by name", () => {
  const titles = async (ids: string[]) => (await searchText("q", options(ids))).hits.map((h) => h.books.map((x) => `${x.source}:${x.title}`));

  it("puts the same work from several sources together, in rank order", async () => {
    answers("kitapyurdu", [{ title: "Aşk", authors: ["Elif Şafak"] }, { title: "Araf", authors: ["Elif Şafak"] }]);
    answers("google", [{ title: "ARAF", authors: ["Elif Safak"], isbn: TR }, { title: "AŞK", authors: ["Elif Shafak", "E. Şafak"] }]);
    const { hits } = await searchText("elif şafak", options(["kitapyurdu", "google"]));
    expect(hits.map((h) => h.books.map((x) => x.source))).toEqual([["Kitapyurdu", "Google Books"], ["Kitapyurdu", "Google Books"]]);
    const merged = hits.map((h) => h.merged);
    expect(merged.find((m) => m.title === "Araf")?.isbn).toBe(TR);
  });

  it("keeps editions with different ISBNs apart, but joins equal ISBNs whatever the title", async () => {
    answers("google", [{ title: "Emma", isbn: EN }, { title: "Emma", isbn: TR }]);
    answers("hardcover", [{ title: "Emma and Lady Susan" }, { title: "Emma (Penguin Classics)", isbn: TR }]);
    const { hits } = await searchText("emma", options(["google", "hardcover"], { keyFor: () => "key" }));
    expect(hits.map((h) => [h.merged.isbn, h.books.length])).toEqual([[EN, 1], [undefined, 1], [TR, 2]]);
  });

  it("doesn't join two authors through a result without an author", async () => {
    // Inventaire's search results never have an author.
    answers("google", [{ title: "Aşk", authors: ["Elif Şafak"] }]);
    answers("inventaire", [{ title: "Aşk" }]);
    answers("openlibrary", [{ title: "Başka" }, { title: "Aşk", authors: ["Stefan Zweig"] }]);
    const { hits } = await searchText("aşk", options(["google", "inventaire", "openlibrary"]));
    const authors = hits.map((h) => h.books.flatMap((x) => x.authors ?? []));
    expect(authors).not.toContainEqual(["Elif Şafak", "Stefan Zweig"]);
  });

  it("puts real matches first and leaves out the rest, unless there is nothing better", async () => {
    answers("google", [{ title: "Aşkın Yolu" }, { title: "Bambaşka" }, { title: "Kırk Kural" }, { title: "Aşk", subtitle: "Kırk Kural" }]);
    const found = async (q: string) => (await searchText(q, options(["google"]))).hits.map((h) => h.merged.title);
    expect(await found("KIRK KURAL AŞK")).toEqual(["Aşk", "Kırk Kural"]);
    expect(await found("xyz")).toHaveLength(4);
  });

  it("lists an ISBN once", async () => {
    answers("kitapyurdu", [{ title: "Nutuk", authors: ["Atatürk"] }]);
    answers("google", [{ title: "Nutuk: 1919-1927", authors: ["Atatürk"], isbn: TR }]);
    answers("openlibrary", [{ title: "Nutuk", authors: ["Atatürk"], isbn: TR }]);
    const { hits } = await searchText("nutuk", options(["kitapyurdu", "google", "openlibrary"]));
    expect(hits.filter((h) => h.merged.isbn === TR)).toHaveLength(1);
  });

  it("goes on without a source that fails", async () => {
    answers("google", [{ title: "Emma" }, {}]);
    vi.spyOn(provider("dr"), "byText").mockRejectedValue(new Error("Error 503"));
    expect(await titles(["dr", "google"])).toEqual([["Google Books:Emma"]]);
  });

  it("lists a book once when Apple has it in both stores", async () => {
    const item = (store: string) => ({ trackId: 1, trackName: "Emma", artistName: "Jane Austen", trackViewUrl: `https://books.apple.com/${store}/book/emma/id1` });
    vi.stubGlobal("fetch", async (url: string) => new Response(JSON.stringify({ results: [item(url.includes("country=tr") ? "tr" : "us")] })));
    expect(await titles(["apple"]).finally(() => vi.unstubAllGlobals())).toEqual([["Apple:Emma"]]);
  });
});

describe("completing a search result", () => {
  it("uses the ISBN from the source's page to ask everyone, and keeps the picked title", async () => {
    const hit = { books: [b("kitapyurdu", { title: "Hayvan Çiftliği", url: "https://www.kitapyurdu.com/kitap/1" })], merged: b("kitapyurdu", {}) };
    vi.spyOn(provider("kitapyurdu"), "details").mockResolvedValue(b("kitapyurdu", { title: "Hayvan Çiftliği", isbn: TR, pages: 152 }));
    knows("google", { title: "Animal Farm", description: "Bir peri masalı", pages: 99 });
    knows("kitapyurdu", { title: "Hayvan Çiftliği", pages: 152 });
    const book = await completeHit(hit, options(["google", "kitapyurdu"]));
    expect(book).toMatchObject({ title: "Hayvan Çiftliği", isbn: TR, description: "Bir peri masalı", pages: 99 });
  });

  it("saves the edition that was shown, without another edition's details", async () => {
    const shown = b("google", { title: "Nutuk", isbn: EN, pages: 599 });
    const other = b("kitapyurdu", { title: "Nutuk" });
    vi.spyOn(provider("kitapyurdu"), "details").mockResolvedValue(b("kitapyurdu", { title: "Nutuk", isbn: TR, publisher: "Can" }));
    knows("google", null);
    const book = await completeHit({ books: [other, shown], merged: shown }, options(["google"]));
    expect(book).toMatchObject({ isbn: EN, pages: 599 });
    expect(book.publisher).toBeUndefined();
  });

  it("keeps the picked book when its page shows another ISBN than the one that was scanned", async () => {
    // Scan an ISBN no source knows, search by name and pick a result: the search window puts the scanned ISBN on it.
    const picked = b("kitapyurdu", { title: "Nutuk", authors: ["Atatürk"], isbn: EN });
    vi.spyOn(provider("kitapyurdu"), "details").mockResolvedValue(b("kitapyurdu", { title: "Nutuk", isbn: TR }));
    knows("kitapyurdu", null);
    expect(await completeHit({ books: [picked], merged: picked }, options(["kitapyurdu"]))).toMatchObject({ title: "Nutuk", authors: ["Atatürk"], isbn: EN });
  });

  it("names each source once", async () => {
    const mine = b("kitapyurdu", { title: "Nutuk", isbn: TR });
    vi.spyOn(provider("kitapyurdu"), "details").mockResolvedValue(null);
    knows("google", { title: "Nutuk" });
    knows("kitapyurdu", { title: "Nutuk" });
    const { source } = await completeHit({ books: [mine], merged: mine }, options(["google", "kitapyurdu"]));
    expect(source.split(", ").sort()).toEqual(["Google Books", "Kitapyurdu"]);
  });

  it("keeps what it has when the source's page fails", async () => {
    vi.spyOn(provider("kitapyurdu"), "details").mockRejectedValue(new Error("No answer in time"));
    const mine = b("kitapyurdu", { title: "Nutuk", publisher: "Yapı Kredi" });
    expect(await completeHit({ books: [mine], merged: mine }, options(["kitapyurdu"]))).toEqual(mine);
  });
});

describe("looking up a barcode", () => {
  const EAN = "0085391163725";
  /** The shop only knows the name on the box. The other source has these films or albums. */
  const scan = async (kind: "movie" | "music", box: Partial<BookData>, catalogue: Partial<BookData>[]) => {
    const source = kind === "movie" ? "wikidata" : "deezer";
    vi.spyOn(provider("upcitemdb"), "byBarcode").mockResolvedValue(b("upcitemdb", { kind, format: "DVD", ...box }));
    vi.spyOn(provider(source), "byText").mockResolvedValue(catalogue.map((x, i) => b(source, { kind, url: `https://example.com/${i}`, ...x })));
    if (source === "deezer") vi.spyOn(provider(source), "byBarcode").mockResolvedValue(null);
    const on = (id: string) => ({ id, on: true });
    const sources = { book: [], movie: [on(source), on("upcitemdb")], music: [on(source), on("upcitemdb")] };
    return (await lookupBarcode(EAN, options([], { sources }))).book;
  };
  const matrix = { title: "The Matrix", year: 1999, authors: ["Lana Wachowski"] };
  const reloaded = { title: "The Matrix Reloaded", year: 2003, authors: ["Lana Wachowski"] };

  it("fills in the film by the name on the box, but keeps the packaging", async () => {
    expect(await scan("movie", { title: "The Matrix", discs: 2 }, [reloaded, { ...matrix, format: "Blu-ray" }])).toMatchObject({ ...matrix, format: "DVD", discs: 2, barcode: EAN });
    expect((await scan("movie", { title: "The Matrix Reloaded" }, [matrix, reloaded])).year).toBe(2003);
    expect((await scan("movie", { title: "The Matrix" }, [reloaded])).authors).toBeUndefined();
  });

  it("doesn't take the first film for its sequel", async () => {
    expect(await scan("movie", { title: "The Matrix Reloaded" }, [matrix])).toMatchObject({ title: "The Matrix Reloaded" });
  });

  it("tells a remake by the year on the box, and doesn't guess without one", async () => {
    const dune = [{ title: "Dune", year: 1984, authors: ["David Lynch"] }, { title: "Dune", year: 2021, authors: ["Denis Villeneuve"] }];
    expect((await scan("movie", { title: "Dune", year: 2021 }, dune)).authors).toEqual(["Denis Villeneuve"]);
    expect((await scan("movie", { title: "Dune" }, dune)).authors).toBeUndefined();
    // One without a year, and two that came out shortly after each other.
    expect((await scan("movie", { title: "Dune" }, [{ ...dune[0], year: undefined }, dune[1]])).authors).toBeUndefined();
    expect((await scan("movie", { title: "Dune" }, [dune[0], { ...dune[1], year: 1985 }])).authors).toBeUndefined();
  });

  it("finds an album whose artist is on the box, but not another artist's", async () => {
    const [abba, queen] = [{ title: "Greatest Hits", authors: ["ABBA"] }, { title: "Greatest Hits", authors: ["Queen"] }];
    expect((await scan("music", { title: "Queen - Greatest Hits" }, [abba, queen])).authors).toEqual(["Queen"]);
    expect((await scan("music", { title: "Queen - Greatest Hits" }, [abba])).authors).toBeUndefined();
  });
});
