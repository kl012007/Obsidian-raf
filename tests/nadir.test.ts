import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BookData } from "../src/book";
import { Incoming, openFile, TARGETS, toItems } from "../src/import";
import { NADIR, readTemplate } from "../src/import-template";
import * as lookup from "../src/lookup";
import type { Order } from "../src/order";
import { PROVIDERS } from "../src/providers";
import { splitNote } from "../src/template";
import { Device, Link, wait } from "./device";

const HEAD = "id;type;title;author;publisher;year;condition;note;price_tl;other_prices;stock;shipping;available;unavailable_since;first_seen;last_seen;url;image;all_text";
interface Row { id: number; title?: string; author?: string; price?: string; stock?: number; ok?: string; gone?: string; seen?: string; type?: string; publisher?: string; year?: string }
const csv = (...rows: Row[]) => "\ufeff" + [HEAD.split(";"), ...rows.map((r) => [
  r.id, r.type ?? "kitap", r.title ?? "Solan Akdeniz", r.author ?? "Faruk Tabak", r.publisher ?? "Yapı Kredi Yayınları", r.year ?? "2010", "Yeni Gibi", "", r.price ?? "1.500,00", "", r.stock ?? 1, "Kargo Alıcıya Ait",
  r.ok ?? "Yes", r.gone ?? "", "2026-12-01", r.seen ?? "2026-12-26", `https://shop.example/x-kitap${r.id}.html`, `https://shop.example/${r.id}.jpg`, "a | b",
])].map((l) => l.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(";")).join("\r\n");
const template = readTemplate(JSON.stringify(NADIR), Object.keys(TARGETS));
const read = (text: string): Incoming[] => {
  const { sheets, from } = openFile("nadir.csv", new TextEncoder().encode(text), [], template);
  return sheets.flatMap((s) => toItems(s, from).items);
};

describe("templates for importing", () => {
  const fields = Object.keys(TARGETS);
  it("has the same one in the docs", () => expect(JSON.parse(readFileSync("docs/import-templates/nadir.json", "utf8"))).toEqual(NADIR));
  it("reads one from a note as well", () => expect(readTemplate("Words\n\n```json\n" + JSON.stringify(NADIR) + "\n```\nMore", fields)).toEqual(template));
  it("says what is wrong", () => {
    const bad = (x: object) => () => readTemplate(JSON.stringify(x), fields);
    expect(() => readTemplate("hello", fields)).toThrow("no JSON");
    expect(bad({ code: "x" })).toThrow("columns");
    expect(bad({ columns: { a: "title" } })).toThrow("code");
    expect(bad({ code: "x", columns: { a: "titel" } })).toThrow("titel");
    expect(bad({ code: "x", columns: { a: "title", b: "keep:type" } })).toThrow("keep:type");
    expect(bad({ code: "x", columns: { a: "year" } })).toThrow("title");
    expect(bad({ code: "x", columns: { a: "title" }, types: { a: "car" } })).toThrow("type");
  });
});

describe("a file of Nadir Kitap", () => {
  it("keeps the number, price, stock and picture", () => {
    const [item] = read(csv({ id: 50, stock: 3 }));
    expect(item).toMatchObject({ kind: "book", code: null, cover: "https://shop.example/50.jpg", offer: { stock: 3, asOf: "2026-12-26", lookUp: true } });
    expect(item.props).toEqual({ title: "Solan Akdeniz", authors: ["Faruk Tabak"], publisher: "Yapı Kredi Yayınları", year: 2010, url: "https://shop.example/x-kitap50.html", sellPrice: 1500, listing: "nadir-50", received: 3, added: "2026-12-01", condition: "Yeni Gibi", shipping: "Kargo Alıcıya Ait" });
  });
  it("knows magazines, several authors, a year in the wrong place and what is gone", () => {
    const [a, b, c] = read(csv({ id: 1, type: "dergi" }, { id: 2, author: "Brigitte Pitarakis - A. Holger Klein", publisher: "2007", year: "" }, { id: 3, ok: "No", gone: "2026-12-20", stock: 1 }));
    expect([a.props.format, a.offer?.lookUp]).toEqual(["Magazine", false]);
    expect(b.props).toMatchObject({ authors: ["Brigitte Pitarakis", "A. Holger Klein"], year: 2007 });
    expect(b.props).not.toHaveProperty("publisher");
    expect(c).toMatchObject({ offer: { stock: 0 }, props: { received: 0, unavailable: "2026-12-20" } });
  });
  it("refuses another file", () => expect(() => read("title;author\nA;B\n")).toThrow("Nadir Kitap"));
  it("is read as always without the template", () => {
    const { sheets, from } = openFile("nadir.csv", new TextEncoder().encode(csv({ id: 50 })));
    expect(toItems(sheets[0], from).items[0]).not.toHaveProperty("offer");
  });
});

describe("into an inventory", () => {
  let d: Device;
  let other: Device | undefined;
  let link: Link;
  beforeEach(async () => {
    vi.useFakeTimers({ now: new Date("2026-12-27T10:00:00") });
    link = new Link();
    d = new Device(link, 0);
    await d.use({ inventory: true, currency: "TRY" });
  });
  afterEach(() => {
    for (const x of [d, other]) (x?.syncs.forEach((s) => s.detach()), x?.libraries.forEach((l) => l.stop()));
    other = undefined;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });
  const bring = async (text: string, how: "fill" | "update" | "skip" = "fill", more: Partial<Incoming> = {}) => {
    const work = Promise.all(read(text).map((i) => d.library.bring({ ...i, ...more }, how, false)));
    await wait(5000);
    return work;
  };
  const props = (path: string, x = d) => splitNote(x.text(path)!).props;
  const sell = (item: string, date = "2026-12-27T10:00"): Order => ({ id: crypto.randomUUID(), at: Date.parse(date), date, lines: [{ item, title: "x", quantity: 1, price: 1 }], payments: {}, included: true });

  it("keeps two listings of one book apart, also with one ISBN", async () => {
    await bring(csv({ id: 1, price: "100,00" }, { id: 2, price: "200,00" }));
    expect(d.notes()).toEqual(["Library/Books/Solan Akdeniz (Faruk Tabak).md", "Library/Books/Solan Akdeniz.md"]);
    for (const f of [...d.library.books().values()]) await d.library.edit(f, { ...d.library.read(f), isbn: "9780441172719" });
    await wait();
    expect([...d.library.books().keys()].sort()).toEqual(["l:nadir-1", "l:nadir-2"]);
    const first = d.library.byCode("9780441172719")!;
    await d.library.saveOrder(sell(`l:${props(first.path).listing}`));
    await wait();
    expect(d.library.isOld(first)).toBe(true);
    // The scanner finds the one that is left.
    const second = d.library.byCode("9780441172719")!;
    expect(second).not.toBe(first);
    expect(props(second.path).stock).toBe(1);
  });
  it("follows the file's price and stock, whatever else is chosen", async () => {
    await bring(csv({ id: 1 }));
    const [r] = await bring(csv({ id: 1, price: "75,50", stock: 4, title: "Other" }), "skip");
    expect(r.state).toBe("changed");
    expect(props("Library/Books/Solan Akdeniz.md")).toMatchObject({ sellPrice: 75.5, stock: 4, received: 4, title: "Solan Akdeniz" });
    expect((await bring(csv({ id: 1, price: "75,50", stock: 4 })))[0].state).toBe("same");
  });
  it("moves what is gone to the old stock and back", async () => {
    expect((await bring(csv({ id: 1, ok: "No", gone: "2026-12-20" })))[0]).toMatchObject({ state: "added", old: true });
    expect(d.notes()).toEqual(["Library/Old stock/Solan Akdeniz.md"]);
    await bring(csv({ id: 1 }));
    await wait();
    expect(d.notes()).toEqual(["Library/Books/Solan Akdeniz.md"]);
    expect(props("Library/Books/Solan Akdeniz.md")).not.toHaveProperty("unavailable");
    await bring(csv({ id: 1, ok: "No", gone: "2026-12-27" }));
    await wait();
    expect(d.notes()).toEqual(["Library/Old stock/Solan Akdeniz.md"]);
    expect(d.text("Library/Library.base")).toContain('endsWith("/Old stock")');
  });
  it("moves what is sold, and puts it back with a cancelled order", async () => {
    await bring(csv({ id: 1 }));
    const note = await d.library.saveOrder(sell("l:nadir-1"));
    await wait();
    expect(d.notes()).toContain("Library/Old stock/Solan Akdeniz.md");
    await d.library.saveOrder({ ...sell("l:nadir-1"), cancelled: true }, note);
    await wait();
    expect(d.notes()).toContain("Library/Books/Solan Akdeniz.md");
  });
  it("doesn't bring back what was sold after the list was made", async () => {
    await bring(csv({ id: 1 }));
    await d.library.saveOrder(sell("l:nadir-1"));
    await wait();
    expect((await bring(csv({ id: 1, seen: "2026-12-26" })))[0].sold).toBe(true);
    expect((await bring(csv({ id: 1, seen: "2026-12-27" })))[0].sold).toBe(true);
    await wait();
    expect(props("Library/Old stock/Solan Akdeniz.md").stock).toBe(0);
    // A later list that still has it counts again.
    expect((await bring(csv({ id: 1, seen: "2026-12-29" })))[0].sold).toBeUndefined();
    await wait();
    expect(props("Library/Books/Solan Akdeniz.md")).toMatchObject({ stock: 1, received: 2 });
  });
  it("recognises what an earlier version imported by its link, with its sales", async () => {
    await d.write("Library/Books/Old.md", '---\ntype: "book"\ntitle: "Solan Akdeniz"\nisbn: "9780441172719"\nurl: "https://shop.example/x-kitap1.html"\nreceived: 3\n---\nMine\n');
    await wait();
    await d.library.saveOrder(sell("9780441172719", "2026-12-20T10:00"));
    await wait();
    await bring(csv({ id: 1, stock: 2 }));
    await wait();
    expect(props("Library/Books/Old.md")).toMatchObject({ listing: "nadir-1", soldAs: ["9780441172719"], received: 3, stock: 2 });
    expect(d.text("Library/Books/Old.md")).toContain("Mine");
  });
  it("links pictures, or saves them, also later", async () => {
    const image = new Uint8Array(2000);
    image.set([0xff, 0xd8]);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(image)));
    await bring(csv({ id: 1 }));
    expect(props("Library/Books/Solan Akdeniz.md").cover).toBe("https://shop.example/1.jpg");
    await bring(csv({ id: 1 }), "skip", { download: true });
    expect(props("Library/Books/Solan Akdeniz.md").cover).toMatch(/^\[\[Library\/Covers\/Solan Akdeniz nadir-1\.jpg\]\]$/);
    vi.unstubAllGlobals();
  });
  it("syncs listings and moves them on the other device too", async () => {
    other = new Device(link, 1);
    await other.use({ inventory: true, currency: "TRY" });
    link.set(true);
    await bring(csv({ id: 1 }, { id: 2 }));
    await wait(60_000);
    expect(other.library.entries()).toHaveLength(2);
    await other.library.saveOrder(sell("l:nadir-2"));
    await wait(60_000);
    for (const x of [d, other]) {
      expect(x.library.isOld(x.library.books().get("l:nadir-2")!)).toBe(true);
      expect(x.library.isOld(x.library.books().get("l:nadir-1")!)).toBe(false);
    }
  });
  it("doesn't search the web when only the file is used", async () => {
    const [text, code] = [vi.spyOn(lookup, "lookupName"), vi.spyOn(lookup, "lookupCode")];
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    await bring(csv({ id: 1 }));
    const [item] = read(csv({ id: 2 }));
    const { offer: _, ...plain } = item;
    const work = d.library.bring({ ...plain, code: "9780441172719", props: { isbn: "9780441172719" } }, "fill", false);
    await wait(5000);
    expect((await work).state).toBe("missing");
    expect([text, code, fetch].map((f) => f.mock.calls.length)).toEqual([0, 0, 0]);
    vi.unstubAllGlobals();
  });
  it("goes back to the shelves when it isn't an inventory any more", async () => {
    await bring(csv({ id: 1, ok: "No" }));
    await d.use({});
    await wait();
    expect(d.notes()).toEqual(["Library/Books/Solan Akdeniz.md"]);
  });
  it("keeps imported templates as notes, and uses them before its own", async () => {
    await d.library.saveImportTemplate(JSON.stringify({ code: "Shop", name: "My shop", columns: { Ad: "title" } }));
    await d.library.saveImportTemplate(JSON.stringify({ ...NADIR, name: "Mine" }));
    await expect(d.library.saveImportTemplate("nonsense")).rejects.toThrow();
    const { all } = await d.library.readImportTemplates();
    expect(all.map((x) => [x.code, x.name]).sort()).toEqual([["nadir", "Mine"], ["shop", "My shop"]]);
    expect(d.library.entries()).toHaveLength(0);
    expect(d.library.templateNames()).not.toContain("shop");
  });
});

describe("looking up by name", () => {
  const known: BookData[] = [];
  const source = PROVIDERS.find((p) => p.byText && p.kinds.includes("book") && !p.key?.required)!;
  const opts = { sources: { ...lookup.normalizeSources(null), book: [{ id: source.id, on: true }] }, smartTurkish: true, keyFor: () => "" };
  beforeEach(() => {
    vi.spyOn(source, "byText").mockImplementation(async () => known.splice(0));
    if (source.byIsbn) vi.spyOn(source, "byIsbn").mockResolvedValue(null);
    if (source.details) vi.spyOn(source, "details").mockResolvedValue(null);
  });
  afterEach(() => vi.restoreAllMocks());
  const ask = (own: Partial<BookData>, found: Partial<BookData>) => {
    known.push({ source: source.name, ...found });
    return lookup.lookupName({ source: "", kind: "book", ...own }, opts).then((r) => r.book);
  };
  const own = { title: "SOSYOLOJİYE GİRİŞ / 3. BASKI", authors: ["İHSAN SEZAL"], publisher: "BETA BASIM YAYIM DAĞITIM A.Ş.", year: 2010 };
  const X = "9780441172719";

  it("takes the ISBN only from the same printing", async () => {
    expect(await ask(own, { title: "Sosyolojiye Giriş", authors: ["İhsan Sezal"], publisher: "Beta Basım Yayım Dağıtım", year: 2010, isbn: X, pages: 300 })).toMatchObject({ isbn: X, pages: 300 });
    const work = await ask(own, { title: "Sosyolojiye Giriş", authors: ["İhsan Sezal"], publisher: "Martı", year: 2010, isbn: X, pages: 300, description: "About" });
    expect(work).toMatchObject({ description: "About" });
    expect([work?.isbn, work?.pages]).toEqual([undefined, undefined]);
  });
  it("takes nothing from another book", async () => {
    expect(await ask(own, { title: "Sosyolojiye Giriş", authors: ["Anthony Giddens"] })).toBeNull();
    expect(await ask(own, { title: "Sosyoloji", authors: ["İhsan Sezal"] })).toBeNull();
    expect(await ask({ title: "Yöntemler Cilt 2", authors: ["A Neuman"] }, { title: "Yöntemler Cilt 1", authors: ["A Neuman"] })).toBeNull();
    expect(await ask({ title: "Destan" }, { title: "Destan", authors: ["Biri"] })).toBeNull();
  });
  it("knows a year from the book's own page, and a longer title of the same printing", async () => {
    vi.spyOn(source, "byText").mockImplementation(async () => known.splice(0));
    if (source.byIsbn) vi.spyOn(source, "byIsbn").mockResolvedValue({ source: source.name, title: "Sosyolojiye Giriş", authors: ["İhsan Sezal"], publisher: "Beta", year: 2010, isbn: X });
    expect(await ask(own, { title: "Sosyolojiye Giriş", authors: ["İhsan Sezal"], publisher: "Beta", isbn: X })).toMatchObject({ isbn: X });
    const life = { title: "GEÇMİŞLE KOLKOLA GÜNEŞ KARABUDA YAŞAMÖYKÜSÜ", authors: ["Gülseren Engström"], publisher: "CEM YAYINEVİ", year: 2009 };
    const hit = { title: "Geçmişle kolkola Güneş Karabuda", authors: ["Gülseren Engström"], publisher: "Cem Yayınevi" };
    expect(await ask(life, { ...hit, year: 2009 })).not.toBeNull();
    expect(await ask(life, { ...hit, year: 2015 })).toBeNull();
  });
  it("knows a subtitle, and names turned around", async () => {
    expect(await ask({ title: "Avrasyacılık - Rusya'nın Kimlik Arayışı", authors: ["Vügar İmanov"] }, { title: "Avrasyacılık", subtitle: "Rusya'nın Kimlik Arayışı", authors: ["Vügar İmanov"] })).not.toBeNull();
    expect(await ask({ title: "Çin Felsefesi Tarihi", authors: ["Fung Yu-lan"] }, { title: "Çin Felsefesi Tarihi", authors: ["Yu-lan Fung"] })).not.toBeNull();
  });
});
