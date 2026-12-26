import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Entry } from "../src/export";
import { duplicates, find, near, toDoc } from "../src/find";
import { fold } from "../src/book";
import type { Kind } from "../src/kinds";
import { splitNote } from "../src/template";
import { Device, wait } from "./device";

const e = (kind: Kind, title: string, props: Record<string, unknown> = {}, text = ""): Entry => ({ path: `Library/${title}.md`, name: title, kind, props: { type: kind, title, ...props }, text });
const all = [
  e("book", "Kürk Mantolu Madonna", { authors: ["Sabahattin Ali"], isbn: "9789750806896", year: 1943, publisher: "YKY", status: "finished", rating: 5, shelf: "B", column: 3, added: "2026-01-01" }, "A sad story about Berlin and a painting that he can't forget at all."),
  e("book", "İnce Memed", { authors: ["Yaşar Kemal"], year: 1955, genres: ["Roman"], status: "to read", added: "2026-01-03" }),
  e("book", "Dune", { authors: ["Frank Herbert"], isbn: "9780441172719", year: 1965, status: "reading", rating: 4, added: "2026-01-02" }),
  e("book", "Children of Dune", { authors: ["Frank Herbert"], year: 1976, rating: 3 }),
  e("movie", "Dune", { directors: ["Denis Villeneuve"], barcode: "0085391163725", year: 2021, format: "Blu-ray" }),
  e("music", "Şımarık", { artists: ["Tarkan"], format: "CD" }),
];
const docs = all.map(toDoc);
for (const d of docs) d.text = fold(d.entry.text ?? "");
const titles = (q: string) => find(docs, q).map((m) => `${m.doc.entry.kind[0]}:${m.doc.entry.props.title as string}`);

describe("searching the library", () => {
  it("by title, author and both, without Turkish letters or accents", () => {
    expect(titles("kurk")).toEqual(["b:Kürk Mantolu Madonna"]);
    expect(titles("ali madonna")).toEqual(["b:Kürk Mantolu Madonna"]);
    expect(titles("INCE MEMED")).toEqual(["b:İnce Memed"]);
    expect(titles("simarik")).toEqual(["m:Şımarık"]);
    expect(titles("herbert")).toEqual(["b:Dune", "b:Children of Dune"]);
  });
  it("puts what is called exactly that first", () => {
    expect(titles("dune").slice(-1)).toEqual(["b:Children of Dune"]);
    expect(titles("dune")).toHaveLength(3);
  });
  it("by ISBN and barcode, whole, in part and in other spellings", () => {
    for (const q of ["9780441172719", "978-0-441-17271-9", "0441172717", "0-441-17271-7", "17271", "978044117"]) expect(titles(q), q).toEqual(["b:Dune"]);
    expect(titles("085391163725")).toEqual(["m:Dune"]);
    expect(titles("9780261103344")).toEqual([]);
  });
  it("while typing, and with typing mistakes", () => {
    for (const q of ["villen", "vileneuve", "Vilelneuve"]) expect(titles(q), q).toEqual(["m:Dune"]);
    expect(titles("memde")).toEqual(["b:İnce Memed"]);
    expect(titles("sabahatin")).toEqual(["b:Kürk Mantolu Madonna"]);
    expect(titles("xyz")).toEqual([]);
    // Dunes, but nothing that only looks a bit like it.
    expect(find([...docs, toDoc(e("music", "Dönence"))], "dune")).toHaveLength(3);
    expect(find([...docs, toDoc(e("music", "Dönence"))], "dunence")).toHaveLength(1);
    expect(near("dune", "dnue", 1)).toBe(true);
    expect(near("dune", "sand", 1)).toBe(false);
  });
  it("by other details, and in one of them only", () => {
    expect(titles("blu-ray")).toEqual(["m:Dune"]);
    expect(titles("column 3")).toEqual(["b:Kürk Mantolu Madonna"]);
    expect(titles("column:3")).toEqual(["b:Kürk Mantolu Madonna"]);
    expect(titles("yazar:kemal")).toEqual(["b:İnce Memed"]);
    expect(titles("year:1950-1970")).toEqual(["b:Dune", "b:İnce Memed"]);
    expect(titles("rating:4+")).toHaveLength(2);
    expect(titles("rating:<4")).toEqual(["b:Children of Dune"]);
    expect(titles("dune -children type:book")).toEqual(["b:Dune"]);
    expect(titles('"of dune"')).toEqual(["b:Children of Dune"]);
    expect(titles("status:reading")).toEqual(["b:Dune"]);
  });
  it("in what is written, with the place", () => {
    expect(find(docs, "painting")[0].snippet).toBe("…sad story about Berlin and a painting that he can't forget at all.");
    expect(titles("madonna berlin")).toEqual(["b:Kürk Mantolu Madonna"]);
  });
  it("is quick with a large library", () => {
    const many = Array.from({ length: 5000 }, (_, i) => toDoc(e("book", `Kitap ${i} ${["Gece", "Deniz", "Yol"][i % 3]}`, { authors: [`Yazar ${i % 300}`], publisher: "Bir Yayınevi", genres: ["Roman", "Tarih"], isbn: "9780441172719" })));
    const at = performance.now();
    for (const q of ["d", "de", "den", "denz 42", "zzzzzzzz"]) find(many, q);
    expect((performance.now() - at) / 5).toBeLessThan(200);
  });
  it("shows the newest first without a query, and copes with odd ones", () => {
    expect(titles("")[0]).toBe("b:İnce Memed");
    for (const q of ['"', "-", ":", "a:", "(", "[x", "\\", "🎬", "author:"]) expect(() => find(docs, q), q).not.toThrow();
  });
});

describe("duplicates", () => {
  it("says why something is one", () => {
    const list = [
      e("book", "Dune", { authors: ["Frank Herbert"], isbn: "9780441172719", copies: 3 }),
      e("book", "DUNE", { authors: ["Frank Herbert"], isbn: "9780441172719" }),
      e("book", "Emma", { authors: ["Jane Austen"], isbn: "9780141439587" }), e("book", "Emma", { authors: ["Jane Austen"], isbn: "9780141439518" }),
      e("movie", "Solaris", { year: 1972 }), e("movie", "Solaris", { year: 2002 }),
      e("book", "Poems"), e("book", "Poems"),
    ];
    expect(duplicates(list).map((d) => [d.why, d.entries.length])).toEqual([
      ["3 copies", 1], ["Same ISBN in 2 notes", 2], ["Same title and author in 2 notes, with different codes", 2],
    ]);
  });
});

describe("several copies", () => {
  let d: Device;
  beforeEach(async () => {
    vi.useFakeTimers();
    d = new Device(null, 0, { downloadCovers: false });
    await d.write("Library/Books/Dune.md", '---\ntype: "book"\ntitle: "Dune"\nauthors: ["Frank Herbert"]\nisbn: "9780441172719"\ncolumn: 3\n---\nMine\n');
    await wait();
  });
  afterEach(() => vi.useRealTimers());
  const run = async <T>(work: Promise<T>): Promise<T> => {
    await wait(3000);
    return work;
  };
  const props = () => splitNote(d.text("Library/Books/Dune.md")!).props;
  const label = [{ name: "column", value: "7" }];

  it("are only counted when asked to", async () => {
    expect(await run(d.library.addCode("9780441172719"))).toMatchObject({ state: "exists" });
    expect(props()).not.toHaveProperty("copies");
    expect(await run(d.library.addCode("9780441172719", undefined, label, true))).toMatchObject({ state: "exists", copies: 2 });
    // Where both of them are.
    expect(props()).toMatchObject({ copies: 2, column: [3, 7] });
    d.settings.countCopies = true;
    expect(await run(d.library.addCode("9780441172719"))).toMatchObject({ copies: 3 });
  });
  it("can be taken back, down to one", async () => {
    const file = d.library.find({ source: "", title: "Dune", isbn: "9780441172719" })!;
    await run(d.library.addCopy(file));
    expect(await run(d.library.addCopy(file, -1))).toBe(1);
    expect(await run(d.library.addCopy(file, -1))).toBe(1);
    expect(props()).not.toHaveProperty("copies");
    expect(d.text("Library/Books/Dune.md")).toContain("Mine");
  });
});
