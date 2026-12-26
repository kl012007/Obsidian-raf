import { isPrint, Kind, KIND } from "./kinds";

/**
 * What a source knows about a book, film or album. Every field except the source is optional, so sources
 * can fill each other's gaps. `authors` also holds directors and artists, and `publisher` studios and labels.
 */
export interface BookData {
  source: string;
  /** Missing means a book. */
  kind?: Kind;
  title?: string;
  subtitle?: string;
  originalTitle?: string;
  authors?: string[];
  translators?: string[];
  publisher?: string;
  year?: number;
  pages?: number;
  isbn?: string;
  /** EAN-13, for films and albums. */
  barcode?: string;
  minutes?: number;
  format?: string;
  discs?: number;
  edition?: string;
  /** Set by hand when it comes in a bigger case than its details suggest. */
  big?: boolean;
  cast?: string[];
  tracks?: string[];
  /** Name of the series that it is a part of, and which part. */
  series?: string;
  volume?: number;
  /** Found as a whole series rather than as one book. Only used to tell results apart. */
  whole?: boolean;
  volumes?: number;
  issues?: number;
  chapters?: number;
  seasons?: number;
  episodes?: number;
  episodesPerSeason?: number[];
  language?: string;
  genres?: string[];
  description?: string;
  /** Remote image address. */
  cover?: string;
  url?: string;
  /** Every source's cover in rank order, for when the first one turns out to be broken. */
  covers?: string[];
}

export type BookField = Exclude<keyof BookData, "source" | "covers" | "kind" | "big" | "whole">;

export const FIELDS: BookField[] = [
  "title", "subtitle", "originalTitle", "authors", "translators", "publisher", "year",
  "pages", "isbn", "barcode", "minutes", "format", "discs", "edition", "cast", "tracks", "series", "volume", "volumes", "issues", "chapters", "seasons", "episodes", "episodesPerSeason", "language", "genres", "description", "cover", "url",
];

/** Returns a valid ISBN-13, or null. ISBN-10 is converted. Accepts spaces, hyphens and an "ISBN" prefix. */
export function toIsbn13(input: unknown): string | null {
  if (typeof input !== "string" && typeof input !== "number") return null;
  const s = String(input).trim().replace(/^(urn:)?isbn(-1[03])?\s*:?\s*/i, "").replace(/[\s\-\u2010-\u2015]/g, "").toUpperCase();
  if (/^97[89]\d{10}$/.test(s)) {
    // 979-0 is sheet music (ISMN), not a book.
    return !s.startsWith("9790") && check13(s.slice(0, 12)) === s[12] ? s : null;
  }
  if (/^\d{9}[\dX]$/.test(s)) {
    const sum = [...s].reduce((n, c, i) => n + (c === "X" ? 10 : +c) * (10 - i), 0);
    if (sum % 11) return null;
    const stem = "978" + s.slice(0, 9);
    return stem + check13(stem);
  }
  return null;
}

function check13(stem: string): string {
  const sum = [...stem].reduce((n, c, i) => n + +c * (i % 2 ? 3 : 1), 0);
  return String((10 - (sum % 10)) % 10);
}

/** A product's barcode as 13 digits. American codes have 12, or 11 when a zero in front got lost because it was read as a number. */
export function toEan13(input: unknown): string | null {
  const s = String(input ?? "").replace(/[\s-]/g, "");
  if (!/^\d{11,13}$/.test(s)) return null;
  const ean = s.padStart(13, "0");
  return check13(ean.slice(0, 12)) === ean[12] ? ean : null;
}

/** The code a product is known by: its ISBN, or else its barcode. */
export const toCode = (input: unknown): string | null => toIsbn13(input) ?? toEan13(input);
export const codeOf = (b: BookData): string | undefined => b.isbn ?? b.barcode;

/** Saves a scanned code under the right name. Only books have ISBNs, and some have another barcode as well. */
export const withCode = (b: BookData, code: string): BookData => {
  const book = isPrint(b.kind);
  return book && toIsbn13(code) ? { ...b, isbn: code } : { ...b, isbn: book ? b.isbn : undefined, barcode: code };
};

/** Finds an ISBN anywhere in a text, such as a web address inside a QR code. */
export function findIsbn(text: string): string | null {
  const whole = toIsbn13(text);
  if (whole) return whole;
  for (const m of text.match(/(?<!\d)97[89](?:[\s-]?\d){10}(?!\d)/g) ?? []) {
    const hit = toIsbn13(m);
    if (hit) return hit;
  }
  for (const m of text.match(/(?<![\dA-Za-z])\d(?:-?\d){8}-?[\dXx](?![\dA-Za-z])/g) ?? []) {
    const hit = toIsbn13(m);
    if (hit) return hit;
  }
  return null;
}

/** Turkish publishers use the 978-975, 978-605, 978-625 and 978-9944 ranges. */
export const isTurkishIsbn = (isbn: string): boolean => /^978(975|605|625|9944)/.test(isbn);

/** Lowercase letters and digits only, with Turkish letters folded, for comparing titles and names. */
export function fold(s: string): string {
  return s
    .replace(/[İIı]/g, "i")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

const LANG_ALIASES: Record<string, string> = {
  tur: "tr", turkce: "tr", eng: "en", ingilizce: "en", ger: "de", deu: "de", almanca: "de", fre: "fr", fra: "fr",
  fransizca: "fr", spa: "es", ispanyolca: "es", ita: "it", italyanca: "it", rus: "ru", rusca: "ru", ara: "ar",
  arapca: "ar", yunanca: "el", portekizce: "pt", cince: "zh", korece: "ko", ibranice: "he", heb: "he", hollandaca: "nl",
  lehce: "pl", pol: "pl", isvecce: "sv", swe: "sv", azerice: "az", aze: "az", osmanlica: "ota", ukraynaca: "uk", ermenice: "hy", bulgarca: "bg",
  jpn: "ja", japonca: "ja", kur: "ku", kurtce: "ku", lat: "la", latince: "la", por: "pt", dut: "nl",
  nld: "nl", gre: "el", ell: "el", per: "fa", fas: "fa", farsca: "fa", chi: "zh", zho: "zh", kor: "ko",
};

/** "tur", "tr" and "TÜRKÇE" all become "Turkish". */
export function languageName(raw: string | undefined | null): string | undefined {
  const s = raw?.trim();
  if (!s) return undefined;
  const key = fold(s);
  const code = LANG_ALIASES[key] ?? key;
  if (/^[a-z]{2,3}( |$)/.test(code) && (code.length <= 3 || code[2] === " ")) {
    if (code === "und" || code === "mul") return undefined;
    try {
      const name = new Intl.DisplayNames(["en"], { type: "language", fallback: "none" }).of(code.split(" ")[0]);
      if (name) return name;
    } catch {
      // Not a language code; keep the text as it is.
    }
  }
  // Fixed rules rather than the device's, so two devices always agree. İ and I only lower correctly as Turkish.
  const locale = /[çğışöüÇĞİŞÖÜ]/.test(s) ? "tr" : "en";
  return s[0].toLocaleUpperCase(locale) + s.slice(1).toLocaleLowerCase(locale);
}

export function yearOf(raw: unknown): number | undefined {
  const m = String(raw ?? "").match(/(?<!\d)(1[4-9]\d\d|20\d\d)(?!\d)/);
  return m ? +m[1] : undefined;
}

export function pagesOf(raw: unknown): number | undefined {
  // The first number, reading "1.250" as a thousand and "352.0" as 352.
  const n = typeof raw === "number" ? raw : Number(String(raw ?? "").match(/\d{1,3}(?:[.,]\d{3})+(?!\d)|\d+/)?.[0].replace(/\D/g, "") ?? 0);
  return Number.isInteger(n) && n > 0 && n < 100_000 ? n : undefined;
}

export function httpsUrl(raw: unknown): string | undefined {
  if (typeof raw !== "string" || !raw) return undefined;
  const s = raw.startsWith("//") ? `https:${raw}` : raw.replace(/^http:/, "https:");
  return /^https:\/\/[^\s"'<>]+$/.test(s) ? s : undefined;
}

/** Trims, drops blanks and repeats. Returns undefined rather than an empty list. */
export function names(list: unknown[] | undefined | null): string[] | undefined {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of list ?? []) {
    if (typeof item !== "string") continue;
    const s = item.replace(/\s+/g, " ").replace(/^[\s,;]+|[\s,;]+$/g, "");
    if (s && !seen.has(fold(s))) {
      seen.add(fold(s));
      out.push(s);
    }
  }
  return out.length ? out : undefined;
}

export function htmlToText(html: string | undefined | null): string | undefined {
  if (!html) return undefined;
  const doc = new DOMParser().parseFromString(html.replace(/<br\s*\/?>|<\/(p|div|li)>/gi, "$&\n"), "text/html");
  doc.querySelectorAll("script, style").forEach((e) => e.remove());
  const text = (doc.body.textContent ?? "").replace(/[ \t\u00a0]+/g, " ").replace(/ ?\n ?/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  return text || undefined;
}

const isEmpty = (v: unknown) => v === undefined || v === null || v === "" || (Array.isArray(v) && !v.length);

/** Removes empty fields, so that "missing" has only one form. */
export function compact(b: BookData): BookData {
  return Object.fromEntries(Object.entries(b).filter(([, v]) => !isEmpty(v))) as unknown as BookData;
}

export interface MergedBook {
  book: BookData;
  /** Which source each field came from. */
  from: Partial<Record<BookField, string>>;
}

/** Takes each field from the first source that has it. `books` must already be in rank order. */
export function mergeBooks(books: BookData[]): MergedBook {
  const book: BookData = { source: names(books.flatMap((b) => b.source.split(", ")))?.join(", ") ?? "" };
  const kind = books.find((b) => b.kind)?.kind;
  if (kind) book.kind = kind;
  if (books.some((b) => b.whole)) book.whole = true;
  const from: MergedBook["from"] = {};
  for (const field of FIELDS) {
    const hit = books.find((b) => !isEmpty(b[field]));
    if (!hit) continue;
    Object.assign(book, { [field]: hit[field] });
    from[field] = hit.source;
  }
  const covers = [...new Set(books.flatMap((b) => b.covers ?? b.cover ?? []))];
  if (covers.length > 1) book.covers = covers;
  return { book, from };
}

/** Whether two results without a shared ISBN look like the same book. */
export function sameWork(a: BookData, b: BookData): boolean {
  if (!a.title || !b.title || fold(a.title) !== fold(b.title)) return false;
  if ((a.kind ?? "book") !== (b.kind ?? "book")) return false;
  // A series often has the name of its first volume.
  if (isPrint(a.kind) && !!a.whole !== !!b.whole) return false;
  if (a.volume && b.volume && a.volume !== b.volume) return false;
  // Films get remade under the same name.
  if (KIND[a.kind ?? "book"].like === "movie" && a.year && b.year && Math.abs(a.year - b.year) > 1) return false;
  if (!a.authors?.length || !b.authors?.length) return true;
  const surname = (n: string) => fold(n).split(" ").pop();
  return a.authors.some((x) => b.authors?.some((y) => surname(x) === surname(y)));
}
