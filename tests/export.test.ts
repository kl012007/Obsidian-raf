import { strFromU8, unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { build, cellOf, choose, columnLabel, columnsOf, defaultPlan, Entry, Plan, readPlans, reviewIn, toTables, usualColumns } from "../src/export";
import { writeCsv } from "../src/files/csv";
import { writeSqlite } from "../src/files/sqlite";
import type { Kind } from "../src/kinds";

// Vite doesn't know this module of Node's yet.
const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
const { mkdtempSync, writeFileSync } = process.getBuiltinModule("node:fs");
const open = (data: Uint8Array) => {
  const file = `${mkdtempSync("/tmp/raf-")}/x.sqlite`;
  writeFileSync(file, data);
  return new DatabaseSync(file);
};

const item = (kind: Kind, name: string, props: Record<string, unknown> = {}, more: Partial<Entry> = {}): Entry => ({ path: `Library/${name}.md`, name, kind, props: { type: kind, title: name, ...props }, ...more });
const library = [
  item("book", "Kürk Mantolu Madonna", { authors: ["Sabahattin Ali"], isbn: "9789750806896", year: 1943, pages: 160, status: "finished", rating: 5, genres: ["Roman"], finished: "2026-02-03", added: "2026-01-02", column: 3 }),
  item("book", "Dune", { authors: ["Frank Herbert"], isbn: 9780441172719, year: 1965, status: "to read", rating: null, genres: ["Science fiction", "Classics"], cover: "[[Library/Covers/dune.jpg]]" }),
  item("movie", "Dune: Part Two", { directors: ["Denis Villeneuve"], year: 2024, status: "watched", rating: 4, minutes: 166 }),
  item("music", "=", { artists: ["Ed Sheeran"], year: 2021, status: "to listen" }),
];
const plan = (p: Partial<Plan> = {}): Plan => ({ ...defaultPlan(","), ...p });
const names = (p: Partial<Plan>) => choose(library, plan(p)).map((e) => e.name);
const text = (d: Uint8Array) => new TextDecoder("utf-8", { ignoreBOM: true }).decode(d);

describe("choosing what to export", () => {
  it("goes by type, status and conditions", () => {
    expect(names({ kinds: ["book"] })).toEqual(["Dune", "Kürk Mantolu Madonna"]);
    expect(names({ statuses: ["finished", "watched"] })).toEqual(["Kürk Mantolu Madonna", "Dune: Part Two"]);
    expect(names({ filters: [{ prop: "genres", op: "contains", value: "fiction" }] })).toEqual(["Dune"]);
    expect(names({ filters: [{ prop: "year", op: "least", value: "1965" }, { prop: "year", op: "most", value: "2021" }] })).toEqual(["Dune", "="]);
    expect(names({ filters: [{ prop: "authors", op: "is", value: "sabahattin ali" }] })).toEqual(["Kürk Mantolu Madonna"]);
    expect(names({ kinds: ["book"], filters: [{ prop: "rating", op: "empty", value: "" }] })).toEqual(["Dune"]);
    expect(names({ kinds: ["book"], filters: [{ prop: "column", op: "filled", value: "" }] })).toEqual(["Kürk Mantolu Madonna"]);
    expect(names({ filters: [{ prop: "added", op: "least", value: "2026-01-01" }] })).toEqual(["Kürk Mantolu Madonna"]);
  });
  it("ignores a condition that isn't filled in yet", () => expect(names({ filters: [{ prop: "title", op: "is", value: " " }] })).toHaveLength(4));
  it("sorts, with empty ones last both ways", () => {
    expect(names({ kinds: ["book"], sort: "rating" })).toEqual(["Kürk Mantolu Madonna", "Dune"]);
    expect(names({ kinds: ["book"], sort: "rating", down: true })).toEqual(["Kürk Mantolu Madonna", "Dune"]);
    expect(names({ kinds: ["book"], sort: "year", down: true })).toEqual(["Dune", "Kürk Mantolu Madonna"]);
  });
  it("offers what is there, also your own properties", () => {
    const all = columnsOf(library);
    expect(all).toContain("column");
    expect(all).not.toContain("subtitle");
    expect(usualColumns(all)).not.toContain("@text");
    expect(columnLabel("originalTitle")).toBe("Original title");
  });
  it("reads saved ones, and drops what isn't one", () => {
    const good = { name: "Books", plan: plan({ kinds: ["book"], columns: ["title"] }) };
    expect(readPlans(JSON.parse(JSON.stringify([good, null, { name: 3 }, { name: "x" }])))).toEqual([good]);
    expect(readPlans([{ name: "x", plan: { format: "toString", filters: [null, { prop: "a", op: "nope", value: "" }] } }])[0].plan).toMatchObject({ format: "xlsx", filters: [] });
    expect(readPlans(undefined)).toEqual([]);
  });
});

describe("cells", () => {
  it("keeps codes as text and takes the brackets off links", () => {
    expect(cellOf(library[1], "isbn")).toBe("9780441172719");
    expect(cellOf(library[1], "cover")).toBe("Library/Covers/dune.jpg");
    expect(cellOf(library[1], "genres")).toBe("Science fiction, Classics");
    expect(cellOf(library[1], "rating")).toBeNull();
    expect(cellOf(item("book", "x", { by: ["[[Ada]]", "[[p/Can|Can]]"] }), "by")).toBe("Ada, Can");
  });
  it("leaves out what only other types have", () => {
    const [books, movies] = toTables(library, ["type", "title", "pages", "minutes"], true, columnLabel);
    expect(books.columns).toEqual(["Title", "Pages"]);
    expect(movies.columns).toEqual(["Title", "Minutes"]);
    expect(toTables(library, ["type", "title"], false, columnLabel)[0].rows).toHaveLength(4);
  });
  it("quotes CSV, and defuses formulas without touching a title like =", () => {
    const csv = (c: string, s: "," | ";" = ",") => writeCsv({ name: "", columns: ["a"], rows: [[c]] }, s).split("\r\n")[1];
    expect(csv('say "hi", you')).toBe('"say ""hi"", you"');
    expect(csv("a;b")).toBe("a;b");
    expect(csv("a;b", ";")).toBe('"a;b"');
    expect(csv("=")).toBe("=");
    expect(csv('=HYPERLINK("http://x")')).toBe('"\'=HYPERLINK(""http://x"")"');
  });
});

describe("files", () => {
  const make = (p: Partial<Plan>, list = library) => build(plan(p), choose(list, plan(p)), "My list");
  const cover = { path: "Library/Covers/dune.jpg", data: new Uint8Array([1, 2, 3]) };
  const covered = library.map((e) => (e.name === "Dune" ? { ...e, cover } : e));

  it("Excel has a sheet for each type", () => {
    const { data, extension } = make({});
    const files = unzipSync(data);
    expect(extension).toBe("xlsx");
    expect(strFromU8(files["xl/workbook.xml"])).toMatch(/name="Books".*name="Movies".*name="Music"/);
    const books = strFromU8(files["xl/worksheets/sheet1.xml"]);
    expect(books).toContain("Kürk Mantolu Madonna");
    expect(books).toMatch(/s="2"><v>46056<\/v>/); // 3 February 2026
    expect(new DOMParser().parseFromString(books, "application/xml").querySelector("parsererror")).toBeNull();
  });
  it("Excel survives strange characters and an empty library", () => {
    const { data } = make({}, [item("book", 'a<b>&"\u0001\ud800 _x0041_ 😀')]);
    expect(strFromU8(unzipSync(data)["xl/worksheets/sheet1.xml"])).toContain("a&lt;b&gt;&amp;&quot; _x005F_x0041_ 😀");
    expect(Object.keys(unzipSync(make({}, []).data))).toContain("xl/worksheets/sheet1.xml");
  });
  it("SQLite is a real database, with the covers in it", () => {
    const db = open(make({ format: "sqlite", covers: true }, covered).data);
    expect(db.prepare("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
    expect(db.prepare("SELECT title, isbn, year FROM books WHERE authors LIKE '%Ali%'").get()).toEqual({ title: "Kürk Mantolu Madonna", isbn: "9789750806896", year: 1943 });
    expect(db.prepare("SELECT coverImage FROM books WHERE title = 'Dune'").get()).toEqual({ coverImage: cover.data });
    expect(db.prepare("SELECT count(*) n FROM music").get()).toEqual({ n: 1 });
  });
  it("SQLite holds long texts, many rows and names that only differ in case", () => {
    const rows = Array.from({ length: 3000 }, (_, i) => [`t${i}`, i % 50 ? null : "ş".repeat(i * 7), i / 4, i % 2 === 0]);
    const db = open(writeSqlite([{ name: 'a "b"', columns: ["Rating", "rating", "id", "on"], rows }]));
    expect(db.prepare("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
    const back = db.prepare('SELECT * FROM "a ""b""" ORDER BY id').all();
    expect(back).toHaveLength(3000);
    expect(back[2950]).toEqual({ id: 2951, Rating: "t2950", "rating 2": "ş".repeat(20650), "id 2": 737.5, on: 1 });
  });
  it("CSV is one table that Excel reads as UTF-8", () => {
    const csv = text(make({ format: "csv", columns: ["title", "year"], separator: ";" }).data);
    expect(csv.startsWith("\ufeffTitle;Year\r\nDune;1965\r\n")).toBe(true);
  });
  it("JSON keeps lists and numbers", () => {
    const [first] = JSON.parse(text(make({ format: "json", kinds: ["book"] }).data));
    expect(first).toMatchObject({ title: "Dune", genres: ["Science fiction", "Classics"], year: 1965, isbn: "9780441172719", cover: "Library/Covers/dune.jpg" });
    expect("rating" in first).toBe(false);
  });
  it("puts covers next to the table in a zip", () => {
    const { data, extension } = make({ format: "csv", covers: true, columns: ["title"] }, covered);
    const files = unzipSync(data);
    expect(extension).toBe("zip");
    expect(Object.keys(files).sort()).toEqual(["Covers/dune.jpg", "My list.csv"]);
    expect(strFromU8(files["My list.csv"])).toContain("Dune,Covers/dune.jpg");
    expect(make({ format: "csv", covers: true }).extension).toBe("csv");
  });
  it("a web page has its covers inside and no code from titles", () => {
    const html = text(make({ format: "html", covers: true }, [...covered, item("book", "<script>x</script>", { url: "https://www.a.com/b?c" })]).data);
    expect(html).toContain("data:image/jpeg;base64,AQID");
    expect(html).not.toContain("<script>");
    expect(html).toContain('<a href="https://www.a.com/b?c">a.com</a>');
  });
  it("Markdown stays a table", () => expect(text(make({ format: "md", columns: ["title"] }, [item("book", "a|b\nc")]).data)).toContain("| a\\|b<br>c |"));
  it("notes are packed as they are", () => {
    const files = unzipSync(make({ format: "notes" }, [{ ...covered[1], content: "---\ntype: book\n---\nHi" }]).data);
    expect(strFromU8(files["Library/Dune.md"])).toContain("Hi");
    expect([...files["Library/Covers/dune.jpg"]]).toEqual([1, 2, 3]);
  });
  it("Goodreads and Letterboxd get their own columns", () => {
    const read = { ...library[0], text: "Intro\n\n## Review\n\nLoved it, \"truly\".\n\n### Why\nx\n\n## Quotes\nno" };
    const g = text(make({ format: "goodreads" }, [read, ...library.slice(1)]).data).split("\r\n");
    expect(g[0]).toContain("Exclusive Shelf");
    expect(g).toHaveLength(4);
    expect(g.join("\n")).toContain("9789750806896,5,,,160,1943,2026/02/03,2026/01/02,read");
    const l = text(make({ format: "letterboxd", statuses: ["watched"] }).data);
    expect(l).toBe("Title,Year,Directors,Rating,WatchedDate,Review\r\nDune: Part Two,2024,Denis Villeneuve,4,,\r\n");
  });
  it("finds the review in a note", () => {
    expect(reviewIn("## Review\n\n## Quotes\nx")).toBe("");
    expect(reviewIn("a\n## Review\ngood\n### More\nyes\n# End")).toBe("good\n### More\nyes");
    expect(reviewIn("nothing")).toBe("");
  });
});
