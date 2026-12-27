import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkFolder, folderFor, newLibrary, readLibraries, readOffers } from "../src/libraries";
import * as lookup from "../src/lookup";
import { splitNote } from "../src/template";
import { Device, Link, wait } from "./device";

const [X, Y] = ["9789750719387", "9780306406157"];
const main = readLibraries({})[0];
const comics = newLibrary([main], "Comics");
const secret = newLibrary([main, comics], "Secret", undefined, { sync: false });
const note = (title = "T", isbn = X, body = "text") => `---\ntype: "book"\ntitle: "${title}"\nisbn: "${isbn}"\n---\n${body}`;

describe("the list of libraries", () => {
  it("starts with what there was before there could be several", () => {
    expect(readLibraries({ folder: "Kitaplar", templates: { book: "Mine", movie: "Movie", music: "Album" } })).toEqual([
      { id: "main", name: "Kitaplar", folder: "Kitaplar", sync: true, templates: { book: "Mine", comic: "Book", manga: "Book", movie: "Movie", series: "Movie", anime: "Movie", music: "Album" } },
    ]);
    expect(readLibraries({ libraries: [comics, comics, { id: "x" }, null, { id: "__proto__", folder: "a" }] }).map((l) => l.id)).toEqual(["main", "comics"]);
  });
  it("gives the same id to the same name on every device", () => {
    expect(newLibrary([main], "Çizgi Roman").id).toBe(newLibrary([main, comics], "çizgi roman", "Elsewhere").id);
    expect(newLibrary([main, { ...comics, name: "Manga", folder: "Manga" }], "Comics").id).toBe("comics-2");
    expect(newLibrary([main], "漫画").id).toBeTruthy();
    expect(newLibrary([main], "!!!", "Odd").id).toBe("library");
  });
  it("keeps folders apart", () => {
    expect(folderFor(' My: "wish/list" #1. ')).toBe("My wish list 1");
    for (const bad of ["", "/", ".hidden", "a/.b", "library", "Library/Comics"]) expect(() => checkFolder(bad, [main]), bad).toThrow();
    expect(() => checkFolder("Shelves", [{ ...main, folder: "Shelves/One" }])).toThrow(/inside/);
    expect(checkFolder("Library 2", [main])).toBe("Library 2");
    expect(() => newLibrary([main, comics], "comics", "Other")).toThrow(/already/);
  });
  it("checks what other devices say", () => {
    expect(readOffers([{ id: "a", name: "A" }, { id: "../x", name: "B" }, { id: "c", name: " " }, 4, null])).toEqual([{ id: "a", name: "A", sync: true }]);
    expect(readOffers("x")).toEqual([]);
  });
});

let link: Link;
let a: Device;
let b: Device;
beforeEach(() => {
  vi.useFakeTimers();
  link = new Link();
  vi.spyOn(lookup, "lookupCode").mockImplementation(async (code) => ({ book: { source: "", isbn: code, title: `Book ${code}` }, from: {}, report: [] }));
});
afterEach(() => {
  for (const d of [a, b]) d?.syncs.forEach((s) => s.detach());
  vi.useRealTimers();
  vi.restoreAllMocks();
});
const pair = async (mine = [main, comics, secret], theirs = [main, comics]) => {
  a = new Device(link, 0, { libraries: mine });
  b = new Device(link, 1, { libraries: theirs });
  link.set(true);
  await wait();
};
const run = async <T>(work: Promise<T>): Promise<T> => {
  await wait();
  return work;
};

describe("two libraries on one device", () => {
  it("don't know about each other's things", async () => {
    a = new Device(null, 0, { libraries: [main, comics] });
    const [one, two] = a.libraries;
    expect(await run(one.addCode(X))).toMatchObject({ state: "added" });
    // The same book is no duplicate in the other one.
    expect(await run(two.addCode(X))).toMatchObject({ state: "added" });
    expect(await run(two.addCode(X, undefined, [], true))).toMatchObject({ state: "exists", copies: 2 });
    expect(a.notes()).toEqual([`Comics/Books/Book ${X}.md`, `Library/Books/Book ${X}.md`]);
    expect(splitNote(a.text(a.notes()[1])!).props).not.toHaveProperty("copies");
    expect([one, two].map((l) => l.entries().map((e) => e.path))).toEqual([[a.notes()[1]], [a.notes()[0]]]);
    await run(two.setUp());
    expect(a.text("Comics/Comics.base")).toContain("Comics");
    expect(a.text("Comics/Templates/Book.md")).toBeTruthy();
  });
  it("scan into the one that is in use", async () => {
    a = new Device(null, 0, { libraries: [main, comics] });
    a.current = "comics";
    await run(a.sync.scan(X));
    expect(a.notes()).toEqual([`Comics/Books/Book ${X}.md`]);
    expect(a.sync.scans[0]).toMatchObject({ lib: "comics", state: "added" });
  });
});

describe("syncing several libraries", () => {
  it("keeps each to itself, and a private one here", async () => {
    await pair();
    await a.write("Library/Books/T.md", note("T", X, "in the first"));
    await a.write("Comics/Books/T.md", note("T", X, "in the second"));
    await a.write("Secret/Books/S.md", note("S", Y));
    await wait();
    expect(b.notes()).toEqual(["Comics/Books/T.md", "Library/Books/T.md"]);
    expect(b.text("Library/Books/T.md")).toContain("in the first");
    expect(b.text("Comics/Books/T.md")).toContain("in the second");
    expect(JSON.stringify(link.sent)).not.toContain(Y);
    // A deletion stays in its library.
    await b.remove("Comics/Books/T.md");
    await wait();
    expect(a.notes()).toEqual(["Library/Books/T.md", "Secret/Books/S.md"]);
  });
  it("sends nothing of a library that the other device doesn't have, and offers it", async () => {
    await pair([main, comics, secret], [main]);
    await a.write("Comics/Books/T.md", note());
    await wait();
    expect(b.notes()).toEqual([]);
    expect(link.sent.filter((s) => s.channel === "raf/comics" && s.m.type !== "hello")).toEqual([]);
    expect(b.sync.offers).toEqual([{ id: "comics", name: "Comics", sync: true, from: "Device 0" }]);
    expect(a.sync.offers).toEqual([]);
  });
  it("can keep the first one private too, and still scan", async () => {
    await pair([{ ...main, sync: false }, comics], [main, comics]);
    await a.write("Library/Books/T.md", note());
    await a.write("Comics/Books/T.md", note());
    await wait();
    expect(b.notes()).toEqual(["Comics/Books/T.md"]);
    b.sync.sendScansTo(b.sync.ready[0]);
    expect(await run(b.sync.scan(Y))).toMatchObject({ state: "added" });
    expect(a.notes()).toContain(`Library/Books/Book ${Y}.md`);
    expect(b.notes()).toEqual(["Comics/Books/T.md"]);
  });
  it.each(Array.from({ length: 25 }, (_, i) => i + 1))("ends the same on both devices, whatever happens (%i)", async (first) => {
    let seed = first * 7919;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    await pair([main, comics], [main, comics]);
    const paths = ["Library", "Comics"].flatMap((l) => ["P", "Q"].map((t, i) => [`${l}/Books/${t}.md`, t, [X, Y][i], l] as const));
    for (let round = 0; round < 60; round++) {
      const d = random() < 0.5 ? a : b;
      const [path, title, isbn, library] = paths[Math.floor(random() * paths.length)];
      const dice = random();
      if (dice < 0.6) await d.write(path, note(title, isbn, `${library} ${round}`));
      else if (dice < 0.75 && d.text(path)) await d.remove(path);
      else if (dice < 0.9) link.set(!link.connected);
      await wait(Math.floor(random() * 6000));
    }
    link.set(false);
    await wait(1000);
    link.set(true);
    await wait(60_000);
    expect(a.notes()).toEqual(b.notes());
    for (const path of a.notes()) {
      expect(splitNote(a.text(path)!)).toEqual(splitNote(b.text(path)!));
      // Never a word from the other library.
      expect(a.text(path)).not.toContain(path.startsWith("Library") ? "Comics" : "Library");
    }
  });
});

describe("scanning for another device", () => {
  it("goes to the library that was chosen, on either device", async () => {
    await pair([main, comics, secret], [main]);
    b.sync.sendScansTo(b.sync.ready[0]);
    expect(b.sync.target?.libraries.map((l) => l.id)).toEqual(["main", "comics", "secret"]);
    b.sync.setLibraryFor(b.sync.me, "comics");
    expect(await run(b.sync.scan(X))).toMatchObject({ state: "added", message: "Added in Comics on Device 0" });
    expect(a.notes()).toEqual([`Comics/Books/Book ${X}.md`]);
    // The hub changes it, and the scanner's labels stay.
    b.sync.setLabels(b.sync.me, [{ name: "column", value: "3" }]);
    await wait();
    expect(a.sync.libraryFor(b.sync.me)).toBe("comics");
    a.sync.setLibraryFor(b.sync.me, "secret");
    await wait();
    await run(b.sync.scan(Y));
    expect(splitNote(a.text(`Secret/Books/Book ${Y}.md`)!).props.column).toBe(3);
    expect(a.sync.scans.map((s) => s.lib)).toEqual(["secret", "comics"]);
    // Shared labels don't change the library either.
    a.sync.setShared([{ name: "row", value: "1" }], [b.sync.me]);
    await wait();
    expect(b.sync.libraryFor(b.sync.me, b.sync.target!.libraries)).toBe("secret");
    expect(b.notes()).toEqual([]);
  });
  it("adds nothing if that library is gone", async () => {
    await pair([main, comics], [main]);
    b.sync.sendScansTo(b.sync.ready[0]);
    const answer = vi.spyOn(b.sync as any, "scanAnswer");
    b.tell("scan", { code: X, k: "k", labels: { n: 0, list: [] }, lib: "gone" });
    await wait();
    expect(a.notes()).toEqual([]);
    expect(answer.mock.calls.at(-1)?.[1]).toMatchObject({ k: "k", state: "failed" });
  });
  it("goes to the first one if none was chosen", async () => {
    await pair([main, comics], [main]);
    b.tell("scan", { code: X, k: "k", labels: { n: 0, list: [] } });
    await wait();
    expect(a.notes()).toEqual([`Library/Books/Book ${X}.md`]);
  });
});

describe("moving a library to another folder", () => {
  /** As the plugin does it: first the setting, then the files. */
  const move = (d: Device, folder: string) => {
    const old = d.library.folder;
    d.settings.libraries = d.settings.libraries.map((l) => (l.id === "main" ? { ...l, folder } : l));
    return run(d.library.moveFrom(old));
  };
  const cover = (folder: string) => `---\ntype: "book"\ntitle: "C"\nisbn: "${Y}"\ncover: "[[${folder}/Covers/c.jpg]]"\n---\nSee [[${folder}/Books/T|that]] and [it](${encodeURI(folder)}/Books/T.md)`;
  const fill = async () => {
    a = new Device(null, 0, { libraries: [main, comics] });
    await run(a.library.setUp());
    await a.write("Library/Books/T.md", note());
    await a.write("Library/Books/C.md", cover("Library"));
    a.vault.folders.add("Library/Covers");
    await run(a.vault.create("Library/Covers/c.jpg", new ArrayBuffer(3)));
    await wait();
  };
  const all = () => a.library.entries().map((e) => e.path).sort();

  it("takes everything along", async () => {
    await fill();
    expect(await move(a, "My books/Shelf 1")).toBe(2);
    expect(all()).toEqual(["My books/Shelf 1/Books/C.md", "My books/Shelf 1/Books/T.md"]);
    expect(a.text("My books/Shelf 1/Books/C.md")).toBe(cover("My books/Shelf 1"));
    expect(a.text("My books/Shelf 1/Library.base")).toContain('inFolder("My books/Shelf 1")');
    expect([...a.vault.files.keys()].filter((p) => p.startsWith("Library/"))).toEqual([]);
  });
  it("goes back to books that were left behind, without losing changes", async () => {
    await fill();
    await a.write("Library/Templates/Book.md", "My template");
    // What 1.4.0 did: another folder with a new shelf, and the books stayed.
    a.settings.libraries = [{ ...main, folder: "New" }, comics];
    a.library.changed();
    await run(a.library.setUp());
    expect(all()).toEqual([]);
    expect(await move(a, "Library")).toBe(0);
    expect(all()).toEqual(["Library/Books/C.md", "Library/Books/T.md"]);
    expect(a.text("Library/Templates/Book.md")).toBe("My template");
    expect([...a.vault.files.keys()].filter((p) => p.startsWith("New/"))).toEqual([]);
  });
  it("never overwrites what is in the new folder", async () => {
    await fill();
    await a.write("Other/Books/T.md", note("Mine", "9780441172719"));
    await a.write("Other/Library.base", "my own");
    await wait();
    expect(await move(a, "Other")).toBe(2);
    expect(all()).toEqual(["Other/Books/C.md", "Other/Books/T 2.md", "Other/Books/T.md"]);
    expect(a.text("Other/Books/T.md")).toContain("Mine");
    expect(a.text("Other/Library.base")).toBe("my own");
  });
  it("doesn't pile up equal shelves", async () => {
    await fill();
    const shelf = (folder: string) => `mine: file.inFolder("${folder}")`;
    await a.write("Library/Library.base", shelf("Library"));
    await a.write("Other/Library.base", shelf("Other"));
    await wait();
    await move(a, "Other");
    expect([...a.vault.files.keys()].filter((p) => p.endsWith(".base"))).toEqual(["Other/Library.base"]);
    expect(a.text("Other/Library.base")).toBe(shelf("Other"));
  });
  it("works into a folder inside it, and out again", async () => {
    await fill();
    expect(await move(a, "Library/Deep")).toBe(2);
    expect(all()).toEqual(["Library/Deep/Books/C.md", "Library/Deep/Books/T.md"]);
    expect(await move(a, "Library")).toBe(2);
    expect(all()).toEqual(["Library/Books/C.md", "Library/Books/T.md"]);
    expect(a.text("Library/Books/C.md")).toBe(cover("Library"));
  });
  it("repairs a folder that was renamed without Raf noticing", async () => {
    await fill();
    a.vault.rename(a.vault.getAbstractFileByPath("Library") as never, "Kitaplık");
    await wait();
    expect(all()).toEqual([]);
    await move(a, "Kitaplık");
    expect(all()).toHaveLength(2);
    expect(a.text("Kitaplık/Books/C.md")).toContain("[[Kitaplık/Covers/c.jpg]]");
    expect(a.text("Kitaplık/Library.base")).toContain('inFolder("Kitaplık")');
  });
  it("repairs it as well after an empty library was made in the old place", async () => {
    await fill();
    a.vault.rename(a.vault.getAbstractFileByPath("Library") as never, "Kitaplık");
    await wait();
    await run(a.library.setUp());
    expect(all()).toEqual([]);
    await move(a, "Kitaplık");
    expect(all()).toHaveLength(2);
    expect(a.text("Kitaplık/Books/C.md")).toBe(cover("Kitaplık"));
    expect(a.text("Kitaplık/Library.base")).toContain('inFolder("Kitaplık")');
    expect(a.text("Library/Library.base")).toBeUndefined();
    expect(a.vault.folders.has("Library")).toBe(false);
  });
  it("is no deletion or change for the other device", async () => {
    await pair([main], [main]);
    await a.write("Library/Books/T.md", note());
    await wait();
    const before = b.text("Library/Books/T.md");
    a.sync.detach();
    await move(a, "Moved");
    a.sync.attach();
    await wait();
    a.sync.syncNow();
    await wait();
    expect(a.notes()).toEqual(["Moved/Books/T.md"]);
    expect(b.notes()).toEqual(["Library/Books/T.md"]);
    expect(b.text("Library/Books/T.md")).toBe(before);
    await b.write("Library/Books/T.md", note("T", X, "changed there"));
    await wait();
    expect(a.text("Moved/Books/T.md")).toContain("changed there");
  });
});
