import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bookId, coverName, imageType } from "../src/library";
import { applyTemplate, render, splitNote, STARTER_TEMPLATES } from "../src/template";
import { Device, wait } from "./device";

const ISBN = "9789750719387";
const EAN = "0085391163725";
const hostile = {
  source: "", title: `- "Foo": bar #x's [y] {{date}} IŞIK İĞDE`, authors: ["A: B", "- C"], description: "First $&\n---\n# {{title}}", isbn: ISBN, year: 2000,
};

describe("filling in a template", () => {
  it.each(Object.keys(STARTER_TEMPLATES).filter((n) => n !== "Item"))("keeps any title as it is (%s)", (name) => {
    const { props } = splitNote(render(STARTER_TEMPLATES[name], hostile, "[[c.jpg]]"));
    expect(props).toMatchObject({ type: "book", title: hostile.title, authors: hostile.authors, isbn: ISBN, cover: "[[c.jpg]]", status: "to read" });
  });

  it("puts text in as it is, once", () => {
    expect(splitNote(render("{{description}}|{{ year }}|{{nope}}|{{genres}}", hostile, undefined)).body).toBe(`${hostile.description}|2000|{{nope}}|`);
  });

  it("lets a template set properties, with or without placeholders", () => {
    const template = '---\ntype: other\nname: {{title}}\nboth: "{{year}}: {{title}}"\nauthors: {{authors}}\nlanguage: Turkish\npublisher:\nmine: 1\n---\n';
    const { props } = splitNote(render(template, { ...hostile, publisher: "Can", language: "English" }, undefined));
    expect(props).toMatchObject({ type: "book", name: hostile.title, both: `2000: ${hostile.title}`, authors: hostile.authors, language: "Turkish", publisher: "Can", mine: 1 });
  });
});

describe("adding a template to a note", () => {
  const journal = render(STARTER_TEMPLATES["Reading journal"], { source: "", title: "Other", authors: ["X"] }, undefined);
  const lines = (s: string) => s.split("\n").map((l) => l.trim()).filter((l) => l && l !== "---");

  it.each([
    ["a full note", '---\ntitle: "Mine"\nrating: 5\n---\n```raf\nshow: cover\n```\n\n## review\nGood\n### Quotes\n> q\n'],
    ["no properties", "Just text\n\n---\nmore\n---\n"],
    ["unclosed properties", "---\ntype: book\ntext"],
    ["an unclosed card", "```raf\nshow: cover"],
    ["an empty note", ""],
  ])("keeps everything in %s, and does nothing the second time", (_, before) => {
    const once = applyTemplate(before, journal);
    let found = 0;
    const want = lines(splitNote(before).body);
    for (const l of lines(once)) if (l === want[found]) found++;
    expect(found).toBe(want.length);
    expect(splitNote(once).props).toMatchObject(splitNote(before).props);
    expect(once).toContain("## Reading log");
    expect(once.match(/^#+ review/gim)).toHaveLength(1);
    expect(applyTemplate(once, journal)).toBe(once);
  });

  it("refuses a note whose properties can't be read, instead of dropping them", () => {
    expect(() => applyTemplate("---\ntitle: a: b: c\n---\ntext", journal)).toThrow();
  });
});

describe("the library", () => {
  let d: Device;
  beforeEach(() => {
    vi.useFakeTimers();
    d = new Device(null, 0, { downloadCovers: true });
    vi.stubGlobal("fetch", async (url: string) => {
      if (url.includes("broken")) return new Response("<html>");
      const image = new Uint8Array(2000);
      image.set([0xff, 0xd8]);
      return new Response(image);
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("finds a book again right after adding it, and after Obsidian has read it", async () => {
    const book = { source: "", title: "Kürk Mantolu Madonna", authors: ["Sabahattin Ali"], isbn: ISBN };
    expect((await d.library.add(book)).state).toBe("added");
    expect((await d.library.add(book)).state).toBe("exists");
    await wait(100);
    expect((await d.library.add(book)).state).toBe("exists");
    expect((await d.library.add({ source: "", title: "KÜRK MANTOLU MADONNA", authors: ["sabahattin ali"] })).state).toBe("exists");
  });

  it("gives books with the same title their own notes and covers", async () => {
    for (const author of ["Can", "Orhan"]) {
      await d.library.add({ source: "", title: "Seçme Şiirler", authors: [author], cover: `https://example.com/${author}.jpg` });
      await wait(100);
    }
    expect(d.notes()).toHaveLength(2);
    const covers = d.notes().map((p) => splitNote(d.text(p)!).props.cover);
    expect(new Set(covers).size).toBe(2);
  });

  it("tries the next cover when one isn't an image", async () => {
    const { file } = await d.library.add({ source: "", title: "T", isbn: ISBN, cover: "https://example.com/broken", covers: ["https://example.com/broken", "https://example.com/ok"] });
    expect(splitNote(d.text(file!.path)!).props.cover).toBe(`[[Library/Covers/${ISBN}.jpg]]`);
  });

  it("tells films with the same title apart, unless they can be the same one", async () => {
    const dune = { source: "", kind: "movie" as const, title: "Dune" };
    await d.library.add({ ...dune, authors: ["David Lynch"], year: 1984, barcode: EAN });
    await wait(100);
    const known = (x: object) => !!d.library.find({ ...dune, ...x });
    expect([known({ year: 1984 }), known({ year: 1985, authors: ["David Lynch"] }), known({ barcode: EAN, year: 2021 })]).toEqual([true, true, true]);
    expect([known({ year: 2021 }), known({ year: 1984, authors: ["Denis Villeneuve"] }), known({ year: 1984, barcode: "0025192018220" }), known({ kind: "book" })]).toEqual([false, false, false, false]);
    expect(d.notes()).toEqual(["Library/Movies/Dune.md"]);
  });

  it("knows a book by its ISBN in any form, or by its own id", () => {
    expect(bookId({ type: "book", isbn: "978-975-07-1938-7", bookId: "u" })).toBe(ISBN);
    expect(bookId({ type: "book", isbn: Number(ISBN) })).toBe(ISBN);
    expect(bookId({ type: "book", bookId: "u", title: "T" })).toBe("u");
    expect(bookId({ type: "book", title: "IŞIK", authors: "X" })).toBe(bookId({ type: "book", title: "ışık", authors: ["x"] }));
    expect(bookId({ title: "T" })).toBeNull();
  });

  it("only takes plain names of real images as covers", () => {
    for (const bad of ["../a.jpg", "a/b.jpg", "a\\b.jpg", ".a.jpg", "a.svg", "a.jpg.md", "", null]) expect(coverName(bad)).toBeNull();
    expect(coverName("Seçme Şiirler (2).jpg")).toBe("Seçme Şiirler (2).jpg");
    expect(imageType(new TextEncoder().encode("<html>".padEnd(2000)).buffer as ArrayBuffer)).toBeNull();
  });
});
