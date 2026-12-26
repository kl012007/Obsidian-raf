import { describe, expect, it } from "vitest";
import { BookData, compact, findIsbn, fold, htmlToText, httpsUrl, languageName, mergeBooks, names, sameWork, toIsbn13, yearOf } from "../src/book";

const book = (source: string, b: Partial<BookData>): BookData => ({ source, ...b });

describe("ISBN", () => {
  it.each([
    ["9789750719387", "9789750719387"],
    ["978-975-07-1938-7", "9789750719387"],
    ["978–0–306–40615–7", "9780306406157"],
    ["ISBN: 0-306-40615-2", "9780306406157"],
    ["urn:isbn:0306406152", "9780306406157"],
    ["080442957x", "9780804429573"],
    [9789750719387, "9789750719387"],
  ])("reads %s", (raw, isbn) => expect(toIsbn13(raw)).toBe(isbn));

  it.each([
    ["wrong check digit", "9789750719388"],
    ["wrong ISBN-10 check digit", "0306406153"],
    ["sheet music", "9790001000008"],
    ["another product's EAN", "8690504000006"],
    ["nothing", undefined],
  ])("refuses %s", (_, raw) => expect(toIsbn13(raw)).toBeNull());

  it.each([
    ["https://example.com/p/1234567890?isbn=9780306406157", "9780306406157"],
    ["ISBN13: 9780306406157", "9780306406157"],
    ["9780306406157 51995", "9780306406157"],
    ["Kitap ISBN978-975-07-1938-7.", "9789750719387"],
    ["97897507193870", null],
    ["https://example.com/", null],
  ])("finds the ISBN in %s", (text, isbn) => expect(findIsbn(text)).toBe(isbn));
});

describe("Turkish text", () => {
  it("folds every form of i and the Turkish letters", () => {
    expect(fold("IŞIK, ılık İĞDIR")).toBe("isik ilik igdir");
    expect(fold("SAATLERİ AYARLAMA ENSTİTÜSÜ")).toBe(fold("Saatleri Ayarlama Enstitüsü"));
    expect(fold("Madonna’nın")).toBe(fold("Madonna'nın"));
  });

  it.each([
    ["tur", "Turkish"], ["tr", "Turkish"], ["TÜRKÇE", "Turkish"], ["İNGİLİZCE", "English"], ["en-US", "English"],
    ["fre", "French"], ["cze", "Czech"], ["Turkish", "Turkish"], ["und", undefined], ["", undefined],
  ])("names the language %s", (raw, name) => expect(languageName(raw)).toBe(name));

  it("doesn't leave a loose dot behind when it lowers İ", () => {
    // "İ".toLowerCase() is "i" plus U+0307 outside a Turkish locale.
    expect(languageName("İBRANİCE")).not.toContain("\u0307");
    expect(languageName("PORTEKİZCE")).not.toContain("\u0307");
  });
});

describe("cleaning", () => {
  it("drops blanks and repeats that differ only in case or accents", () => {
    expect(names([" Sabahattin  Ali, ", "SABAHATTİN ALİ", "", null, 5])).toEqual(["Sabahattin Ali"]);
    expect(names([" ", undefined])).toBeUndefined();
  });

  it("turns HTML into text without running or keeping scripts", () => {
    expect(htmlToText("<p>Bir&nbsp;gün</p><p>İki<br>üç</p><script>x()</script>")).toBe("Bir gün\nİki\nüç");
    expect(htmlToText("<p> </p>")).toBeUndefined();
  });

  it("only lets https addresses through", () => {
    expect(httpsUrl("//img.example.com/a.jpg")).toBe("https://img.example.com/a.jpg");
    expect(httpsUrl("http://example.com/a")).toBe("https://example.com/a");
    expect(httpsUrl("javascript:alert(1)")).toBeUndefined();
    expect(httpsUrl('https://example.com/"><img>')).toBeUndefined();
  });

  it("finds the year in any date format", () => {
    expect([yearOf("15.03.2020"), yearOf("2019-05-01"), yearOf("c1998"), yearOf("9789750719387"), yearOf(undefined)]).toEqual([2020, 2019, 1998, undefined, undefined]);
  });
});

describe("combining sources", () => {
  it("takes each field from the first source that has it", () => {
    const { book: b, from } = mergeBooks([
      book("A", { title: "Tutunamayanlar", authors: [], description: "" }),
      book("B", { title: "TUTUNAMAYANLAR", authors: ["Oğuz Atay"], pages: 724 }),
      book("C", { authors: ["O. Atay"], description: "Roman" }),
    ]);
    expect(b).toEqual({ source: "A, B, C", title: "Tutunamayanlar", authors: ["Oğuz Atay"], pages: 724, description: "Roman" });
    expect(from).toEqual({ title: "A", authors: "B", pages: "B", description: "C" });
  });

  it("copes with no sources at all", () => expect(compact(mergeBooks([]).book)).toEqual({}));

  it("recognises the same work across spellings, but not another author's", () => {
    const a = book("A", { title: "AŞK", authors: ["Elif Şafak"] });
    expect(sameWork(a, book("B", { title: "Aşk", authors: ["E. Safak"] }))).toBe(true);
    expect(sameWork(a, book("B", { title: "Aşk", authors: ["Stefan Zweig"] }))).toBe(false);
  });
});
