import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sameWork } from "../src/book";
import { duplicates } from "../src/find";
import { openFile, toItems } from "../src/import";
import { isBig } from "../src/kinds";
import { widenBase } from "../src/library";
import { completeHit, lookupIsbn, normalizeSources, searchText } from "../src/lookup";
import { PROVIDERS } from "../src/providers";
import { splitNote } from "../src/template";
import { parseRanges, partsOf, reachOf, seasonAt, toRanges } from "../src/track";
import { Device, Link, wait } from "./device";

const ISBN = "9781421580364";

describe("how far", () => {
  it.each([
    [{ type: "book", pages: 300 }, "page", 300], [{ type: "book" }, "page", 0], [{ type: "book", volumes: 7, pages: 3000 }, "page", 3000],
    [{ type: "manga", volumes: 41 }, "volume", 41], [{ type: "manga" }, "volume", 0], [{ type: "manga", progressIn: "chapters", chapters: 364 }, "chapter", 364],
    [{ type: "manga", isbn: ISBN, pages: 200 }, "page", 200], [{ type: "manga", volume: 3 }, "page", 0],
    [{ type: "comic", issues: 75 }, "issue", 75], [{ type: "comic" }, "issue", 0], [{ type: "comic", volumes: 10 }, "volume", 10], [{ type: "comic", pages: 90 }, "page", 90],
    [{ type: "series", episodes: 62 }, "episode", 62], [{ type: "anime" }, "episode", 0],
  ])("%j", (props, word, total) => expect(reachOf(props)).toEqual({ word, total }));
  it("films and albums aren't counted", () => expect([reachOf({ type: "movie" }), reachOf({ type: "music" })]).toEqual([null, null]));
  it("knows the season", () => {
    expect([1, 7, 8, 62, 63].map((n) => seasonAt([7, 13, 13, 13, 16], n))).toEqual(["Season 1, episode 1", "Season 1, episode 7", "Season 2, episode 1", "Season 5, episode 16", ""]);
    expect([seasonAt("7, 13", 9), seasonAt(undefined, 3), seasonAt([7, 0, 5], 9)]).toEqual(["Season 2, episode 2", "", ""]);
  });
  it("what a series is made of", () => {
    expect([{ type: "book", volumes: 7 }, { type: "book" }, { type: "manga", volumes: 41 }, { type: "manga", isbn: ISBN }, { type: "comic" }, { type: "series", seasons: 5 }, { type: "movie" }].map((p) => partsOf(p)?.word ?? null)).toEqual(
      ["volume", null, "volume", null, "issue", "season", null]);
    expect(toRanges(parseRanges("1-3, 5 ,4, 9-9;12 – 14"))).toBe("1-5, 9, 12-14");
    expect(toRanges(parseRanges(["1", 3, "x", "0", "5-2"]))).toBe("1, 3");
    expect(parseRanges("1-99999").size).toBe(2000);
    expect(toRanges(parseRanges(undefined))).toBe("");
  });
  it("boxes with several seasons are bigger", () => expect([isBig({ type: "series", seasons: 5 }), isBig({ type: "series", seasons: 1 }), isBig({ type: "manga", volumes: 9 })]).toEqual([true, false, false]));
});

describe("the new kinds", () => {
  const provider = (id: string) => PROVIDERS.find((p) => p.id === id)!;
  const opts = { sources: normalizeSources(null), smartTurkish: false, keyFor: () => "" };
  afterEach(() => void vi.restoreAllMocks());
  const quiet = () => PROVIDERS.forEach((p) => {
    if (p.byText) vi.spyOn(p, "byText").mockResolvedValue([]);
    if (p.byIsbn) vi.spyOn(p, "byIsbn").mockResolvedValue(null);
    if (p.details) vi.spyOn(p, "details").mockResolvedValue(null);
  });
  it("a whole series isn't mixed up with its first volume", async () => {
    quiet();
    vi.spyOn(provider("anilist"), "byText").mockResolvedValue([{ source: "AniList", kind: "manga", whole: true, title: "Berserk", authors: ["Kentarou Miura"] }]);
    const google = vi.spyOn(provider("google"), "byText").mockResolvedValue([{ source: "Google Books", title: "Berserk", authors: ["Kentaro Miura"], isbn: ISBN }]);
    const { hits } = await searchText("berserk", opts, "manga");
    expect(google).toHaveBeenCalledWith("berserk", "", "book");
    expect(hits.map((h) => [h.merged.kind, h.merged.isbn])).toEqual([["manga", undefined], ["manga", ISBN]]);
    vi.spyOn(provider("google"), "byIsbn").mockResolvedValue({ source: "Google Books", title: "Berserk Volume 1", pages: 224, genres: ["Comics & Graphic Novels"] });
    expect(await completeHit(hits[1], opts)).toMatchObject({ kind: "manga", title: "Berserk", pages: 224, isbn: ISBN });
  });
  it.each([[["Comics & Graphic Novels", "Manga", "Action"], "manga"], [["Çizgi Roman"], "comic"], [["Graphic novels"], "comic"], [["Fiction"], undefined], [["Comic plays"], undefined], [["Management"], undefined]])("a scanned book filed under %j is one", async (genres, kind) => {
    quiet();
    vi.spyOn(provider("google"), "byIsbn").mockResolvedValue({ source: "Google Books", title: "T", genres });
    expect((await lookupIsbn(ISBN, opts)).book.kind).toBe(kind);
  });
  it("volumes without an ISBN are different things", () => {
    const vol = (volume: number) => ({ source: "", title: "Safahat", authors: ["Mehmet Akif Ersoy"], volume });
    expect([sameWork(vol(1), vol(2)), sameWork(vol(1), vol(1))]).toEqual([false, true]);
    const e = (volume: number) => ({ path: `${volume}`, name: "", kind: "book" as const, props: { title: "Safahat", authors: ["M"], volume, bookId: `u${volume}` } });
    expect(duplicates([e(1), e(2)])).toEqual([]);
  });
  it("come from a list", () => {
    const { sheets } = openFile("a.csv", new TextEncoder().encode("Title,Type,Volumes,Owned\nBerserk,Manga,42,1-12\nZagor,Çizgi roman,,\nDark,TV Series,,\nMonster,Anime,,\nDune,Movie,,\nNutuk,Kitap,,\nSpecial,tvMovie,,\n"));
    const { items } = toItems(sheets[0], null);
    expect(items.map((i) => i.kind)).toEqual(["manga", "comic", "series", "anime", "movie", "book", "movie"]);
    expect(items[0].props).toMatchObject({ volumes: 42, owned: "1-12" });
  });
});

describe("in the library", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());
  const run = async <T>(work: Promise<T>): Promise<T> => {
    await wait();
    return work;
  };
  const props = (d: Device, path: string) => splitNote(d.text(path)!).props;

  it("the status follows the episodes, and a book can become a manga", async () => {
    const d = new Device(null, 0);
    await run(d.library.add({ source: "", kind: "series", title: "Dark", authors: ["Baran bo Odar"], publisher: "Netflix", seasons: 3, episodes: 26, episodesPerSeason: [10, 8, 8] }));
    await wait();
    const at = "Library/Series/Dark.md";
    const file = d.vault.getFileByPath(at)!;
    expect(props(d, at)).toMatchObject({ type: "series", creators: ["Baran bo Odar"], network: "Netflix", status: "to watch", episodesPerSeason: [10, 8, 8] });
    await run(d.library.setProgress(file, 3));
    expect(props(d, at)).toMatchObject({ status: "watching", progress: 3, started: expect.any(String) });
    await run(d.library.setProgress(file, 26));
    expect(props(d, at)).toMatchObject({ status: "watched", finished: expect.any(String) });
    await run(d.library.setOwned(file, () => new Set([1, 2])));
    expect(props(d, at).owned).toBe("1-2");
    await wait();
    // Editing keeps what the form doesn't show.
    await run(d.library.edit(file, { ...d.library.read(file), title: "DARK" }));
    expect(props(d, at)).toMatchObject({ title: "DARK", owned: "1-2", episodesPerSeason: [10, 8, 8], progress: 26 });

    await d.write("Library/Books/B.md", `---\ntype: "book"\ntitle: "B"\nauthors: ["A"]\nisbn: "${ISBN}"\nstatus: "finished"\nseries: 3\n---\ntext`);
    await wait();
    const book = d.vault.getFileByPath("Library/Books/B.md")!;
    await run(d.library.edit(book, { ...d.library.read(book), kind: "manga" }));
    await wait();
    expect(props(d, "Library/Books/B.md")).toEqual({ type: "manga", title: "B", authors: ["A"], isbn: ISBN, status: "finished", series: 3 });
    expect(d.library.books().get(ISBN)).toBe(book);
  });

  it("an older shelf gets the new kinds once, and nothing else in it changes", async () => {
    const old = `filters:\n  and:\n    - file.inFolder("Library")\n    - or:\n        - note.type == "book"\n        - note.type == "movie"\n        - note.type == "music"\nformulas:\n  mine: 1 + 1\nviews:\n  - type: raf-shelf\n    name: Music\n    filters:\n      and:\n        - note.type == "music"\n  - type: table\n    name: Everything\n`;
    const now = widenBase(old);
    expect(now.match(/note\.type == "manga"/g)).toHaveLength(2);
    expect(now).toContain("  mine: 1 + 1\n");
    expect(now.indexOf("name: Anime")).toBeLessThan(now.indexOf("name: Everything"));
    expect(widenBase(now)).toBe(now);
    expect(widenBase("filters: my own")).toBe("filters: my own");
    const d = new Device(null, 0);
    await run(d.library.setUp());
    const made = d.text("Library/Library.base")!;
    expect(widenBase(made)).toBe(made);
    expect(made).toContain('        - note.type == "manga"\n');
  });

  it("aren't sent to a device whose Raf doesn't know them", async () => {
    const link = new Link();
    const [a, b] = [new Device(link, 0), new Device(link, 1)];
    // What 1.5 says when it connects.
    const old = b.sync as unknown as { greet(peer: object, re: boolean): void; send(peer: object, m: object): void; me: string };
    old.greet = (peer, re) => old.send(peer, { t: "hello", v: 1, from: old.me, auto: true, re });
    await a.write("Library/Manga/Berserk.md", '---\ntype: "manga"\ntitle: "Berserk"\nbookId: "u1"\n---\n');
    await a.write("Library/Books/T.md", `---\ntype: "book"\ntitle: "T"\nisbn: "${ISBN}"\n---\n`);
    link.set(true);
    await wait();
    a.sync.syncNow();
    await wait();
    await a.write("Library/Manga/Berserk.md", '---\ntype: "manga"\ntitle: "Berserk"\nbookId: "u1"\nrating: 5\n---\n');
    await wait();
    expect(b.notes()).toEqual(["Library/Books/T.md"]);
    // After its update everything arrives.
    delete (b.sync as unknown as { greet?: unknown }).greet;
    link.set(false);
    await wait();
    link.set(true);
    await wait();
    expect(b.notes()).toEqual(["Library/Books/T.md", "Library/Manga/Berserk.md"]);
    expect(props(b, "Library/Manga/Berserk.md").rating).toBe(5);
    for (const d of [a, b]) d.sync.detach();
  });
});
