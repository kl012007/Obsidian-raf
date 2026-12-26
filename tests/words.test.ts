import { readdirSync, readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { build, columnLabel, columnsOf, defaultPlan, Entry, reviewIn } from "../src/export";
import { bodyFor, openFile, putUnder, toItems } from "../src/import";
import { KIND, KINDS } from "../src/kinds";
import { fitBase, ordersBase, stockBase } from "../src/library";
import { METHOD, PERIODS } from "../src/order";
import { readSettings } from "../src/settings-data";
import { starter } from "../src/template";
import { TR } from "../src/tr";
import { capital, inEnglish, small, speak, t } from "../src/words";

afterEach(() => speak(""));

/** Everything that goes through t, as it stands in tr.ts. */
function said(code: string): string[] {
  const out = [...code.matchAll(/\bt\("((?:[^"\\]|\\.)*)"\)/g)].map((m) => JSON.parse(`"${m[1]}"`) as string);
  const read = (from: number): [string, number] => {
    let [text, n, i] = ["", 0, from];
    while (code[i] !== "`") {
      if (code.startsWith("${", i)) {
        text += `{${n++}}`;
        let depth = 1;
        for (i += 2; depth; i++) {
          if (code[i] === "`") i = read(i + 1)[1];
          else if (code[i] === '"') while (code[++i] !== '"') if (code[i] === "\\") i++;
          if (code[i] === "{") depth++;
          if (code[i] === "}") depth--;
        }
      } else text += code[i++];
    }
    return [text, i];
  };
  for (const m of code.matchAll(/(?<![\w$.])t`/g)) out.push(read(m.index + 2)[0]);
  return out;
}

describe("Turkish", () => {
  const files = readdirSync("src", { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".ts") && !/^(tr|words)\.ts$/.test(f));
  const code = files.map((f) => readFileSync(`src/${f}`, "utf8"));

  it("has everything that Raf says", () => {
    const all = code.flatMap(said);
    expect(all.length).toBeGreaterThan(700);
    expect(all.filter((s) => !(s in TR))).toEqual([]);
    const named = KINDS.flatMap((k) => [KIND[k].one, KIND[k].many, KIND[k].linkFile, KIND[k].creatorLabel, KIND[k].makerLabel, ...KIND[k].statuses, KIND[k].one.toLowerCase(), KIND[k].many.toLowerCase(), ...KIND[k].formats.filter((f) => !/^(DVD|CD|Blu-ray|4K UHD)$/.test(f))]);
    expect([...named, ...Object.values(METHOD), ...Object.values(PERIODS)].filter((s) => !(s in TR))).toEqual([]);
    const about = code.flatMap((c) => [...c.matchAll(/\b(?:about|help): "([^"]+)"/g)].map((m) => m[1]));
    expect(about.length).toBeGreaterThan(20);
    expect(about.filter((s) => !(s in TR))).toEqual([]);
  });
  it("only asks for values that are there", () => {
    const holes = (s: string) => s.match(/\{\d+\}/g) ?? [];
    expect(Object.entries(TR).filter(([en, tr]) => !tr || holes(tr).some((h) => !holes(en).includes(h)))).toEqual([]);
  });
  it("puts values in, also ones that look like a place for one", () => {
    expect(t`Copy ${2}`).toBe("Copy 2");
    expect(t("Series||of books")).toBe("Series");
    speak("tr");
    expect(t`Copy ${2}`).toBe("2. kopya");
    expect(t`Couldn't open ${"{1}"}: ${"x"}`).toBe("{1} açılamadı: x");
    expect(t`Linked ${3} file${"s"}`).toBe("3 dosya bağlandı");
    expect([t("Series||of books"), t("Series"), t("constructor"), t("my own status")]).toEqual(["Seri", "Dizi", "constructor", "my own status"]);
    expect([small("Işık"), capital("izlendi"), capital("")]).toEqual(["ışık", "İzlendi", ""]);
    speak("nonsense");
    expect(t("Save")).toBe("Save");
  });
  it("remembers the choice, and starts with Obsidian's", () => {
    expect(readSettings(null).language).toBe("");
    expect(readSettings({ language: "tr" })).toMatchObject({ language: "tr", currency: "TRY" });
    expect(readSettings({ language: "toString" }).language).toBe("");
  });
});

describe("Files made in Turkish", () => {
  const props = {
    type: "book", title: "İnce Memed", subtitle: "Bir", originalTitle: "Memed", authors: ["Yaşar Kemal"], translators: ["A", "B"], publisher: "YKY", year: 1955, series: "Memed", volume: 1, pages: 436, format: "Paperback",
    edition: "12", isbn: "9789750807145", language: "Turkish", genres: ["Roman"], status: "finished", rating: 5, progress: 436, started: "2026-01-02", finished: "2026-01-09", added: "2026-01-01", copies: 2, price: 120, currency: "TRY",
    bought: "2026-01-01", difference: ["Signed"], "price 2": 80, "currency 2": "EUR", "bought 2": "2026-02-01", shelf: "A3", url: "https://example.com/x",
  };
  const entry: Entry = { path: "L/Books/İnce Memed.md", name: "İnce Memed", kind: "book", props, text: "" };
  const others: Entry[] = [
    { path: "L/Movies/A.md", name: "A", kind: "movie", props: { type: "movie", title: "A", directors: ["D"], cast: ["C"], studio: "S", year: 2001, minutes: 90, format: "DVD", discs: 2, big: true, barcode: "0888837168618", status: "watched", files: ["a.mkv"] } },
    { path: "L/Series/B.md", name: "B", kind: "series", props: { type: "series", title: "B", creators: ["D"], network: "N", seasons: 2, episodes: 20, episodesPerSeason: [10, 10], owned: "1", progress: 3, status: "watching" } },
    { path: "L/Manga/C.md", name: "C", kind: "manga", props: { type: "manga", title: "C", authors: ["D"], volumes: 7, chapters: 90, issues: 3, progressIn: "chapters", status: "dropped", bookId: "11111111-1111-4111-8111-111111111111" } },
    { path: "L/Music/E.md", name: "E", kind: "music", props: { type: "music", title: "E", artists: ["D"], label: "L", stock: 4, received: 4, sellPrice: 12.5, buyPrice: 8, vat: 10 } },
  ];
  const again = (language: "en" | "tr", format: "xlsx" | "csv", known: string[]) => {
    speak(language);
    const { data, extension } = build({ ...defaultPlan(), format, columns: columnsOf([entry, ...others]) }, [entry, ...others], "x");
    speak("");
    const opened = openFile(`x.${extension}`, data, known);
    return opened.sheets.filter((sheet) => sheet.on).flatMap((sheet) => toItems(sheet, opened.from, opened.pictures).items);
  };
  it("come back as they were, whatever the language is then", () => {
    speak("tr");
    expect([columnLabel("price 2"), columnLabel("sellPrice"), columnLabel("shelf"), inEnglish("Fiyat 2")]).toEqual(["Fiyat 2", "Satış fiyatı", "Raf", "Price 2"]);
    for (const format of ["xlsx", "csv"] as const) {
      for (const known of [[], columnsOf([entry, ...others])]) {
        const [english, turkish] = [again("en", format, known), again("tr", format, known)];
        expect(english).toHaveLength(5);
        expect(turkish).toEqual(english);
      }
    }
  });
  it("have a shelf that still becomes an inventory after the language changed", () => {
    const stock = stockBase("L");
    const normal = fitBase(stock, "L", false);
    speak("tr");
    const [turkishStock, turkish] = [stockBase("L"), fitBase(stockBase("L"), "L", false)];
    expect(turkish).toContain("name: Kitaplar");
    expect(turkish).toContain("  note.status:\n    displayName: Durum\n");
    expect(turkishStock).toContain("displayName: Satış fiyatı");
    expect(ordersBase("L")).toContain("  note.customer:\n    displayName: Müşteri\n");
    expect(fitBase(normal, "L", true)).toBe(turkishStock);
    const own = normal.replace("name: Everything", "name: Mine");
    const wide = fitBase(own, "L", true);
    expect(wide).toContain("name: Stok\n");
    speak("en");
    expect(fitBase(wide, "L", true)).toBe(wide);
    expect(fitBase(wide, "L", false)).toBe(own);
    expect(fitBase(turkish, "L", true)).toBe(stock);
  });
  it("have headings that a review is still put under", () => {
    speak("tr");
    const text = starter("Book");
    expect(text).toContain("## İnceleme\n");
    expect(text).toContain("status: to read");
    expect(starter("Reading journal")).toContain("| Tarih | Sayfa | Düşünceler |");
    expect(bodyFor({ kind: "book", props: {}, code: null, review: "Güzel", notes: "Not aldım" }, text)).toMatch(/## İnceleme\n\nGüzel\n[^]*## Notlar\n\nNot aldım\n/);
    speak("en");
    expect(putUnder("## İnceleme\n", "Review", "Fine")).toBe("## İnceleme\n\nFine\n");
    expect(reviewIn("## İnceleme\n\nFine\n\n## Notlar\nx")).toBe("Fine");
    expect(putUnder("text", "Review", "Fine")).toContain("## Review\n\nFine");
  });
});
