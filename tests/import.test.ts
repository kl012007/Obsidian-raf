import { strToU8, zipSync } from "fflate";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { build, choose, columnsOf, defaultPlan, Entry, Format, Plan } from "../src/export";
import { changesFor, Incoming, openFile, putUnder, toItems } from "../src/import";
import { splitNote } from "../src/template";
import { Device, wait } from "./device";

const items = (name: string, data: string | Uint8Array, library: string[] = []): Incoming[] => {
  const o = openFile(name, typeof data === "string" ? strToU8(data) : data, library);
  return o.sheets.filter((s) => s.on).flatMap((s) => toItems(s, o.from, o.pictures).items);
};

describe("files of other apps", () => {
  it("Goodreads", () => {
    const [dune, tr, next] = items("goodreads_library_export.csv", `Book Id,Title,Author,Author l-f,Additional Authors,ISBN,ISBN13,My Rating,Average Rating,Publisher,Binding,Number of Pages,Year Published,Original Publication Year,Date Read,Date Added,Bookshelves,Bookshelves with positions,Exclusive Shelf,My Review,Spoiler,Private Notes,Read Count,Owned Copies
234225,"Dune (Dune, #1)",Frank Herbert,"Herbert, Frank",,"=""0441172717""","=""9780441172719""",5,4.27,Ace,Paperback,604,1990,1965,2024/03/09,2024/01/02,"favorites, sci-fi","favorites (#1), sci-fi (#3)",read,"Great.<br/><br/>Would <i>read</i> again &amp; again",,"Lent to Ada",1,1
1,Kürk Mantolu Madonna,Sabahattin Ali,"Ali, Sabahattin","Biri Başka","=""""","=""9789753638029""",0,4.5,YKY,Mass Market Paperback,160,2020,1943,,2024/02/02,currently-reading,currently-reading (#1),currently-reading,,,,0,0
2,No Codes,Some One,"One, Some",,"=""""","=""""",0,3,,,,,1999,,2024/02/03,to-read,to-read (#2),to-read,,,,0,0
`);
    expect(dune).toMatchObject({ kind: "book", code: "9780441172719", review: "Great.\n\nWould *read* again & again", notes: "Lent to Ada" });
    expect(dune.props).toEqual({
      title: "Dune", series: "Dune, #1", authors: ["Frank Herbert"], publisher: "Ace", year: 1990, pages: 604, format: "Paperback", isbn: "9780441172719",
      rating: 5, finished: "2024-03-09", added: "2024-01-02", status: "finished", shelves: ["favorites", "sci-fi"],
    });
    expect(tr.props).toMatchObject({ authors: ["Sabahattin Ali", "Biri Başka"], status: "reading" });
    expect(tr.props).not.toHaveProperty("shelves");
    expect(tr.props).not.toHaveProperty("rating");
    expect(next).toMatchObject({ code: null, props: { status: "to read", year: 1999 } });
  });
  it("StoryGraph", () => {
    const [b] = items("x.csv", `Title,Authors,Contributors,ISBN/UID,Format,Read Status,Date Added,Last Date Read,Dates Read,Read Count,Moods,Pace,Character- or Plot-Driven?,Strong Character Development?,Loveable Characters?,Diverse Characters?,Flawed Characters?,Star Rating,Review,Content Warnings,Content Warning Description,Tags,Owned?
Dune,Frank Herbert,Someone (Narrator),9780441172719,paperback,did-not-finish,2024/01/02,,,0,dark,slow,A mix,,,,,3.75,,,,"space, sand",Yes
`);
    expect(b.props).toEqual({ title: "Dune", authors: ["Frank Herbert"], format: "Paperback", isbn: "9780441172719", rating: 3.75, added: "2024-01-02", status: "dropped", shelves: ["space", "sand"] });
  });
  it("Letterboxd's zip, without what was deleted", () => {
    const o = items("letterboxd-me.zip", zipSync({
      "watched.csv": strToU8("Date,Name,Year,Letterboxd URI\n2024-01-05,Dune: Part Two,2024,https://boxd.it/abc\n"),
      "ratings.csv": strToU8("Date,Name,Year,Letterboxd URI,Rating\n2024-01-05,Dune: Part Two,2024,https://boxd.it/abc,4.5\n"),
      "watchlist.csv": strToU8("Date,Name,Year,Letterboxd URI\n2024-02-01,Nosferatu,1922,https://boxd.it/x\n"),
      "profile.csv": strToU8("Name,Email Address\nme,x@example.com\n"),
      "deleted/diary.csv": strToU8("Date,Name,Year,Letterboxd URI\n2024-02-01,Gone,1922,https://boxd.it/y\n"),
    }));
    expect(o.map((x) => [x.kind, x.props.title, x.props.status, x.props.rating])).toEqual([
      ["movie", "Dune: Part Two", "watched", undefined], ["movie", "Dune: Part Two", "watched", 4.5], ["movie", "Nosferatu", "to watch", undefined],
    ]);
  });
  it("IMDb, which counts to ten", () => {
    const [m] = items("ratings.csv", `Const,Your Rating,Date Rated,Title,Original Title,URL,Title Type,IMDb Rating,Runtime (mins),Year,Genres,Num Votes,Release Date,Directors
tt0015864,8,2024-05-01,The Gold Rush,The Gold Rush,https://www.imdb.com/title/tt0015864,Movie,8.1,95,1925,"Adventure, Comedy",123,1925-06-26,Charles Chaplin
`);
    expect(m).toMatchObject({ kind: "movie", props: { title: "The Gold Rush", rating: 4, minutes: 95, year: 1925, directors: ["Charles Chaplin"], genres: ["Adventure", "Comedy"], finished: "2024-05-01", status: "watched" } });
  });
  it("Discogs", () => {
    const [a] = items("me-collection.csv", `Catalog#,Artist,Title,Label,Format,Rating,Released,release_id,CollectionFolder,Date Added,Collection Media Condition,Collection Sleeve Condition,Collection Notes
ABC 1,Nirvana (2),Songs,"Sub Pop","2xLP, Album, RE",4,1994,123,Uncategorized,2024-01-02 10:11:12,Mint (M),,Gift
`);
    expect(a).toMatchObject({ kind: "music", notes: "Gift", props: { title: "Songs", artists: ["Nirvana"], label: "Sub Pop", format: "Vinyl", discs: 2, year: 1994, rating: 4, added: "2024-01-02", condition: "Mint (M)" } });
    expect(a.props).not.toHaveProperty("shelves");
  });
  it("LibraryThing, with tabs and names turned around", () => {
    const [b] = items("librarything.tsv", "Book Id\tTitle\tPrimary Author\tSecondary Author\tMedia\tISBN\tPage Count\tRating\n1\tDune\tHerbert, Frank\t\tPaper Book\t[0441172717]\t604\t4.5\n");
    expect(b.props).toMatchObject({ title: "Dune", authors: ["Frank Herbert"], isbn: "9780441172719", pages: 604, rating: 4.5 });
  });
});

describe("other files", () => {
  it("a Turkish list from Excel, in its old encoding and with semicolons", () => {
    const text = "Kitap Adı;Yazar;Yayınevi;Sayfa Sayısı;ISBN;Durum;Puan;Okuma Tarihi;Raf No\nŞeker Portakalı;José;Can Yayınları;182;9789750738609;Okundu;5;3.4.2021;B2\nİnce Memed;Yaşar Kemal;YKY;436;;Okunacak;;;B3\n";
    const code: Record<string, number> = { ı: 0xfd, Ş: 0xde, ş: 0xfe, İ: 0xdd, é: 0xe9 };
    const [a, b] = items("kitaplarim.csv", Uint8Array.from([...text].map((c) => code[c] ?? c.charCodeAt(0))));
    expect(a.props).toMatchObject({ title: "Şeker Portakalı", authors: ["José"], publisher: "Can Yayınları", pages: 182, status: "finished", rating: 5, finished: "2021-04-03", "Raf No": "B2" });
    expect(b.props).toMatchObject({ title: "İnce Memed", status: "to read" });
  });
  it("a bare list of codes, or of titles", () => {
    expect(items("Pasted.txt", "9780441172719\n0-441-17271-7\n085391163725\nDune\n").map((i) => i.code ?? i.props.title)).toEqual(["9780441172719", "9780441172719", "0085391163725", "Dune"]);
    expect(items("Pasted.txt", "Dune\nSerenad\n").map((i) => i.props.title)).toEqual(["Dune", "Serenad"]);
    expect(items("x.json", '["Dune","9780441172719"]').map((i) => i.code ?? i.props.title)).toEqual(["Dune", "9780441172719"]);
  });
  it("codes that a spreadsheet took the zeros from, and those it broke", () => {
    const o = openFile("x.csv", strToU8("Title,ISBN\nDune,441172717\nOther,9.78044E+12\n"));
    const { items: list, bad } = toItems(o.sheets[0], null);
    expect(list.map((i) => i.code)).toEqual(["9780441172719", null]);
    expect(bad).toBe(1);
  });
  it("knows days and months from the rest of the column", () => {
    const days = (a: string, b: string) => items("x.csv", `Title,Finished\nA,${a}\nB,${b}\n`).map((i) => i.props.finished);
    expect(days("03/04/2021", "13/04/2021")).toEqual(["2021-04-03", "2021-04-13"]);
    expect(days("03/04/2021", "03/24/2021")).toEqual(["2021-03-04", "2021-03-24"]);
    expect(days("26 Dec 2021", "31.02.2021")).toEqual(["2021-12-26", undefined]);
  });
  it("tells several people from a name turned around", () => {
    const authors = (...list: string[]) => items("x.csv", `Title,Author\n${list.map((a, i) => `T${i},"${a}"`).join("\n")}\n`).map((i) => i.props.authors);
    expect(authors("Herbert, Frank", "Kemal, Yaşar", "Le Guin, Ursula", "Ali, Sabahattin", "Pamuk, Orhan", "Eco, Umberto")[0]).toEqual(["Frank Herbert"]);
    expect(authors("Neil Gaiman, Terry Pratchett", "Frank Herbert")[0]).toEqual(["Neil Gaiman", "Terry Pratchett"]);
  });
  it("says clearly what it can't read", () => {
    expect(() => openFile("a.xls", Uint8Array.from([0xd0, 0xcf, 0x11, 0xe0, 0, 0]))).toThrow(/\.xlsx/);
    expect(() => openFile("a.pdf", strToU8("%PDF-1.7"))).toThrow(/PDF/);
    expect(() => openFile("a.json", strToU8("{oops"))).toThrow(/mistake/);
    expect(() => openFile("a.html", strToU8("<html>"))).toThrow(/can't read/);
    expect(() => openFile("a.md", strToU8("hello"))).toThrow(/isn't about/);
    expect(openFile("a.csv", strToU8("")).sheets).toEqual([]);
  });
});

describe("there and back", () => {
  const item = (kind: Entry["kind"], name: string, props: Record<string, unknown>): Entry => ({
    path: `Library/${name}.md`, name, kind, props: { type: kind, title: name, added: "2026-01-02", ...props }, text: "Mine\n\n## Review\n\nGood; \"really\"\n\n## Notes\n\nx", content: "",
  });
  const list = [
    item("book", "Kürk Mantolu Madonna", { authors: ["Sabahattin Ali", "Ada, Jr."], isbn: "9789750806896", year: 1943, status: "finished", rating: 4.5, genres: ["Roman", "Classic"], finished: "2026-02-03", column: 3, box: "007", bookId: "b1" }),
    item("movie", "Dune", { directors: ["Denis Villeneuve"], barcode: "0085391163725", year: 2021, minutes: 155, format: "4K UHD", discs: 2, edition: "Special Edition", status: "to watch", big: true }),
    item("music", "=", { artists: ["Ed Sheeran"], label: "Atlantic", format: "CD", status: "listened" }),
  ];
  const all = columnsOf(list);
  const back = (format: Format, more: Partial<Plan> = {}, entries = list) => {
    const plan = { ...defaultPlan(","), format, columns: all, ...more };
    const { data, extension } = build(plan, choose(entries, plan), "List");
    return items(`List.${extension}`, data, Object.keys(Object.assign({}, ...list.map((e) => e.props))));
  };
  const want = list.map((e) => Object.fromEntries(Object.entries(e.props).filter(([k]) => k !== "type")));

  it.each<Format>(["xlsx", "csv", "sqlite", "json"])("%s", (format) => {
    const got = back(format);
    expect(got.map((i) => i.kind)).toEqual(["book", "movie", "music"]);
    // Text files don't know numbers from text, and a comma in a name can't be told from one between names.
    const loose = (p: Record<string, unknown>) => (format === "json" ? p : Object.fromEntries(Object.entries(p).map(([k, v]) => [k, Array.isArray(v) ? v.join(", ") : ["column", "box"].includes(k) ? String(v) : v])));
    expect(got.map((i) => loose(i.props))).toEqual(want.map(loose));
    expect(got[0].body).toContain("## Review\n\nGood; \"really\"");
  });
  it("notes, with their covers", () => {
    const cover = { path: "Library/Covers/k.jpg", data: new Uint8Array([9, 8, 7]) };
    const e = { ...list[0], cover, content: '---\ntype: "book"\ntitle: "K"\nauthors: ["S"]\ncover: "[[Library/Covers/k.jpg]]"\nmine: 1\n---\n```raf\n```\n\nText\n' };
    const [got] = back("notes", {}, [e]);
    expect(got).toMatchObject({ kind: "book", body: "```raf\n```\n\nText", props: { title: "K", authors: ["S"], mine: 1 } });
    expect([...(got.picture ?? [])]).toEqual([9, 8, 7]);
  });
  it("covers in a database and in a zip", () => {
    const covered = [{ ...list[0], cover: { path: "Library/Covers/k.jpg", data: new Uint8Array([9, 8, 7]) } }, list[1]];
    for (const format of ["sqlite", "xlsx", "csv"] as const) expect(back(format, { covers: true }, covered).map((i) => i.picture?.length), format).toEqual([3, undefined]);
  });
  it("Goodreads", () => expect(back("goodreads")[0]).toMatchObject({ review: 'Good; "really"', code: "9789750806896", props: { status: "finished", finished: "2026-02-03" } }));
});

describe("what changes on something that is there", () => {
  const have = { title: "Dune", status: "to read", rating: null, progress: 0, pages: 600 };
  const from = { kind: "book", code: null, props: { title: "DUNE", status: "finished", rating: 5, progress: 604, pages: 604, added: "2020-01-01" } } as Incoming;
  it("fills only what nobody chose", () => expect(changesFor(have, from, "fill")).toEqual({ status: "finished", rating: 5, progress: 604 }));
  it("or lets the file win", () => expect(changesFor(have, from, "update")).toMatchObject({ title: "DUNE", pages: 604 }));
  it("doesn't go back from a status", () => expect(changesFor({ ...have, status: "dropped" }, from, "fill")).not.toHaveProperty("status"));
  it("puts text under its heading, once", () => {
    const body = "```raf\n```\n\n## Review\n\n## Quotes\nq\n";
    const once = putUnder(body, "Review", "Good");
    expect(once).toBe("```raf\n```\n\n## Review\n\nGood\n\n## Quotes\nq\n");
    expect(putUnder(once, "Review", "Good")).toBe(once);
    expect(putUnder("Hi", "Review", "Good")).toBe("Hi\n\n## Review\n\nGood\n");
  });
});

describe("into the library", () => {
  let d: Device;
  beforeEach(() => {
    vi.useFakeTimers();
    d = new Device(null, 0, { downloadCovers: true });
  });
  afterEach(() => vi.useRealTimers());
  const bring = async (list: Incoming[], how: "fill" | "update" | "skip" = "fill") => {
    const work = Promise.all(list.map((i) => d.library.bring(i, how, false)));
    await wait(5000);
    return (await work).map((r) => r.state);
  };
  const csv = "Title,Author,ISBN,Status,Rating,Review,Column\nDune,Frank Herbert,9780441172719,read,5,Loved it,3\nNo Code,Ada,,to read,,,\n";

  it("makes notes from the template, with what the file says", async () => {
    expect(await bring(items("x.csv", csv))).toEqual(["added", "added"]);
    const { props, body } = splitNote(d.text("Library/Books/Dune.md")!);
    expect(props).toMatchObject({ type: "book", title: "Dune", isbn: "9780441172719", status: "finished", rating: 5, column: 3 });
    expect(body).toMatch(/^```raf\n```/);
    expect(body).toMatch(/## Review\n\nLoved it\n\n## Quotes/);
    expect(splitNote(d.text("Library/Books/No Code.md")!).props.bookId).toBeTruthy();
  });
  it("does nothing the second time, not even at the same moment", async () => {
    const list = items("x.csv", csv);
    expect((await bring([...list, ...list])).sort()).toEqual(["added", "added", "same", "same"]);
    const before = d.text("Library/Books/Dune.md");
    expect(await bring(list)).toEqual(["same", "same"]);
    expect(await bring(list, "skip")).toEqual(["same", "same"]);
    expect(d.text("Library/Books/Dune.md")).toBe(before);
    expect(d.notes()).toHaveLength(2);
  });
  it("completes what is there and keeps what was written", async () => {
    await d.write("Library/Books/D.md", '---\ntype: "book"\ntitle: "Dune"\nauthors: ["Frank Herbert"]\nisbn: "9780441172719"\nstatus: "to read"\nrating: null\npages: 600\n---\nMy words\n');
    await wait();
    expect(await bring(items("x.csv", csv).slice(0, 1))).toEqual(["changed"]);
    const { props, body } = splitNote(d.text("Library/Books/D.md")!);
    expect(props).toMatchObject({ status: "finished", rating: 5, pages: 600 });
    expect(body).toBe("My words\n\n## Review\n\nLoved it\n");
  });
  it("says when nothing is known about a code", async () => {
    vi.spyOn(d.library as unknown as { lookup: () => unknown }, "lookup").mockReturnValue({ sources: { book: [], movie: [], music: [] }, smartTurkish: true, keyFor: () => "" });
    expect(await bring(items("Pasted.txt", "9780441172719\n"))).toEqual(["missing"]);
  });
});
