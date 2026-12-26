import { describe, expect, it } from "vitest";
import { codeOf, toCode, toEan13 } from "../src/book";
import { bareTitle, isBig, packaging } from "../src/kinds";
import { bookId } from "../src/library";

const EAN = "0085391163725";

describe("barcodes", () => {
  it("are 13 digits, whichever form they come in", () => {
    for (const x of ["085391163725", EAN, "0 85391 16372 5"]) expect(toEan13(x), x).toBe(EAN);
    for (const bad of ["085391163726", "85391163", "", null, undefined, "https://example.com/085391163725"]) expect(toEan13(bad)).toBeNull();
  });
  it("survive being read as a number, which drops the zeros in front", () => {
    expect(bookId({ type: "movie", title: "T", barcode: 85391163725 })).toBe(EAN);
  });
  it("are ISBNs only for books", () => {
    expect(toCode("9789750719387")).toBe("9789750719387");
    expect(codeOf({ source: "", barcode: EAN })).toBe(EAN);
    expect(bookId({ type: "movie", isbn: "9789750719387", bookId: "u" })).toBe("u");
    expect(bookId({ type: "movie", barcode: "085391163725" })).toBe(EAN);
  });
});

describe("what a product's name says", () => {
  it.each([
    ["Dune (2-Disc Special Edition) [Blu-ray]", { format: "Blu-ray", discs: 2, edition: "Special Edition" }],
    ["The Wall 2CD Limited Edition", { format: "CD", discs: 2, edition: "Limited Edition" }],
    ["Alien 40th Anniversary Edition [4K Ultra HD + Blu-ray]", { format: "4K UHD", edition: "40th Anniversary Edition" }],
    ["Sezen Aksu - Gülümse (Plak) Özel Baskı", { format: "Vinyl", edition: "Özel Baskı" }],
  ])("reads the packaging of %s", (name, found) => expect(packaging(name)).toEqual({ discs: undefined, ...found }));

  it.each(["Toy Story 3 DVD", "Apollo 13 DVD", "Adele 25 CD", "Fantastic Four Disc"])("doesn't take the number in %s for discs", (name) => expect(packaging(name).discs).toBeUndefined());
  it("doesn't take a word from the title for an edition", () => expect(packaging("The Ultimate Gift DVD").edition).toBeUndefined());

  it.each([
    ["The Matrix [Blu-ray + Digital]", "The Matrix"],
    ["Dune: Part Two (4K Ultra HD)", "Dune: Part Two"],
    ["[REC]", "[REC]"],
    ["The New Mutants DVD", "The New Mutants"],
    ["New Order - Substance CD", "New Order - Substance"],
    ["(500) Days of Summer (DVD, 2009)", "(500) Days of Summer"],
    ["Bee Gees - The Ultimate Collection CD", "Bee Gees - The Ultimate Collection"],
    ["LP - Lost On You (CD)", "LP - Lost On You"],
    ["Vinyl: Season 1 DVD", "Vinyl: Season 1"],
  ])("finds the bare title of %s", (name, title) => expect(bareTitle(name)).toBe(title));

  it("knows what comes in a bigger case", () => {
    expect([{ discs: 2 }, { discs: 3 }, { edition: "Special Edition" }, { discs: 5, big: false }].map((x) => isBig({ type: "movie", ...x }))).toEqual([false, true, true, false]);
    expect([{ discs: 1 }, { discs: 2 }, { discs: 2, format: "Vinyl" }].map((x) => isBig({ type: "music", ...x }))).toEqual([false, true, false]);
    expect(isBig({ type: "book", discs: 9, edition: "Special" })).toBe(false);
  });
});
