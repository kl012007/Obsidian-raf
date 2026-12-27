import { fold, toCode } from "./book";
import type { Entry } from "./export";
import { copiesOf, isPrint, KIND, KINDS } from "./kinds";
import { bookId, creators } from "./library";
import { parseKey } from "./purchase";
import { small, t } from "./words";

/** Something in the library with its words, made ready to be searched. */
export interface Doc {
  entry: Entry;
  title: string;
  /** Groups of words, and how much it counts to find something there. */
  parts: { words: string[]; weight: number }[];
  codes: string[];
  text?: string;
}

export interface Match {
  doc: Doc;
  score: number;
  /** A piece of the note, if that is where it was found. */
  snippet?: string;
  /** Only nearly what was typed. */
  guess?: boolean;
}

const flat = (v: unknown): string => (Array.isArray(v) ? v.map(flat).join(" ") : v === null || v === undefined || typeof v === "object" ? "" : String(v).replace(/^!?\[\[([^\]|]*)(?:\|([^\]]*))?\]\]$/, (_, path: string, name?: string) => name ?? path));
const words = (s: string): string[] => fold(s).split(" ").filter(Boolean);
/** Not worth finding something by. */
const SILENT = new Set(["type", "cover", "url", "bookId", "big", "added", "progress", "files", "progressIn", "episodesPerSeason", "owned"]);
const NAMED = new Set(["title", "subtitle", "originalTitle", "series", "authors", "directors", "artists", "isbn", "barcode"]);

export function toDoc(entry: Entry): Doc {
  const { props: p, kind } = entry;
  const title = flat(p.title ?? entry.name);
  const rest = Object.entries(p).filter(([k]) => !SILENT.has(k) && !NAMED.has(k));
  return {
    entry,
    title: fold(title),
    parts: [
      { words: words(title), weight: 1 },
      { words: words(flat(creators(p, kind))), weight: 0.85 },
      { words: words([p.subtitle, p.originalTitle, p.series, entry.name].map(flat).join(" ")), weight: 0.7 },
      // With the names of the user's own properties, so that "column 3" finds something.
      { words: rest.flatMap(([k, v]) => (flat(v) ? words(`${k in KNOWN || parseKey(k)?.field === "difference" ? "" : k} ${flat(v)}`) : [])), weight: 0.45 },
    ],
    codes: [flat(p.isbn), flat(p.barcode)].map((c) => toCode(c) ?? c.replace(/[^\dXx]/g, "")).filter(Boolean),
  };
}
const KNOWN: Record<string, 1> = { publisher: 1, studio: 1, label: 1, year: 1, format: 1, edition: 1, language: 1, genres: 1, status: 1, cast: 1, translators: 1, pages: 1, minutes: 1, rating: 1, discs: 1, started: 1, finished: 1, lentTo: 1, lentOn: 1, dueBack: 1 };

// What someone typed

interface Term {
  words: string[];
  /** Numbers that could be the start or a part of an ISBN or barcode. */
  digits: string;
  not: boolean;
  /** Only in this property, as in "author:kemal". */
  field?: string;
  raw: string;
}

const FIELDS: Record<string, string> = {
  title: "title", name: "title", ad: "title", baslik: "title", author: "@by", by: "@by", director: "@by", artist: "@by", yazar: "@by", yonetmen: "@by", sanatci: "@by",
  publisher: "@maker", studio: "@maker", yayinevi: "@maker", genre: "genres", tur: "genres", year: "year", yil: "year", isbn: "@code", barcode: "@code", barkod: "@code",
  status: "status", durum: "status", rating: "rating", stars: "rating", puan: "rating", language: "language", lang: "language", dil: "language", translator: "translators", cevirmen: "translators",
  type: "type", tip: "type", copies: "copies", kopya: "copies", tag: "@tags", tags: "@tags", etiket: "@tags", lent: "lentTo", odunc: "lentTo", difference: "@tags",
};

export function parse(query: string): Term[] {
  return [...query.matchAll(/(-?)(?:([\p{L}\p{N}_-]+):)?(?:"([^"]*)"?|(\S+))/gu)].flatMap(([, minus, key, quoted, bare]): Term[] => {
    const raw = quoted ?? bare;
    const w = words(raw);
    if (!w.length && !/^[<>]/.test(raw)) return [];
    const digits = raw.replace(/[-\s]/g, "");
    return [{ words: w, digits: /^\d{4,13}[Xx]?$/.test(digits) ? digits : "", not: !!minus, raw, ...(key ? { field: FIELDS[fold(key)] ?? key } : {}) }];
  });
}

/** How well one word fits another: the same, its start, a part of it, or nearly the same. */
function fit(want: string, have: string): number {
  if (want === have) return 10;
  if (have.startsWith(want)) return 8;
  if (want.length > 2 && have.includes(want)) return 5;
  const most = want.length >= 8 ? 2 : want.length >= 4 ? 1 : 0;
  // While typing, the end is still missing.
  return most && !/\d/.test(want) && (near(want, have, most) || (have.length > want.length + most && near(want, have.slice(0, want.length), 1))) ? 3 : 0;
}

/** Whether at most this many letters are wrong, missing, too many or swapped. */
export function near(a: string, b: string, most: number): boolean {
  if (Math.abs(a.length - b.length) > most) return false;
  let before: number[] = [];
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) next[j] = Math.min(next[j], before[j - 2] + 1);
    }
    if (Math.min(...next) > most) return false;
    [before, row] = [row, next];
  }
  return row[b.length] <= most;
}

const follows = (list: string[], all: string[]): boolean => all.some((_, i) => list.every((w, n) => (n === list.length - 1 ? all[i + n]?.startsWith(w) : all[i + n] === w)));

function inField(doc: Doc, t: Term): number {
  const { props: p, kind } = doc.entry;
  const { field = "" } = t;
  if (field === "@code") return doc.codes.some((c) => c.includes(toCode(t.raw) ?? t.raw.replace(/[-\s]/g, ""))) ? 10 : 0;
  const key = field === "@by" ? KIND[kind].creator : field === "@maker" ? KIND[kind].maker : (Object.keys(p).find((k) => fold(k) === fold(field)) ?? field);
  const value = field === "@tags" ? [p.tags, Object.entries(p).filter(([k]) => parseKey(k)?.field === "difference").map(([, v]) => v)] : p[key];
  // "year:1990-2000", "rating:>=4" and "rating:4+"
  const [, from, to] = t.raw.match(/^(\d+(?:\.\d+)?)(?:-|\.\.)(\d+(?:\.\d+)?)$/) ?? [];
  const [, sign, n] = t.raw.match(/^([<>]=?)\s*(\d+(?:\.\d+)?)$/) ?? [];
  const plus = t.raw.match(/^(\d+(?:\.\d+)?)\+$/)?.[1];
  const number = value === null || value === undefined || value === "" ? NaN : Number(value);
  if (from) return number >= Number(from) && number <= Number(to) ? 5 : 0;
  if (plus) return number >= Number(plus) ? 5 : 0;
  if (sign) return (sign === ">" ? number > Number(n) : sign === ">=" ? number >= Number(n) : sign === "<" ? number < Number(n) : number <= Number(n)) ? 5 : 0;
  const all = words(flat(value));
  if (/^\d+$/.test(t.raw)) return all.includes(t.raw) || number === Number(t.raw) ? 8 : 0;
  return follows(t.words, all) ? 8 : t.words.every((w) => all.some((a) => fit(w, a) > 0)) ? 4 : 0;
}

function anywhere(doc: Doc, t: Term, text: string, least = 1): number {
  let best = 0;
  if (t.digits) for (const c of doc.codes) if (c.includes(t.digits)) best = Math.max(best, c === t.digits ? 30 : 9);
  for (const { words: all, weight } of doc.parts) {
    if (t.words.length > 1) best = Math.max(best, follows(t.words, all) ? 10 * weight : 0);
    else for (const have of all) {
      const n = fit(t.words[0], have);
      if (n >= least) best = Math.max(best, n * weight);
    }
  }
  if (!best && text && t.words.join(" ").length > 2 && text.includes(` ${t.words.join(" ")}`)) best = 0.5;
  return best;
}

/** Finds everything that fits all that was typed, the best first. Without a query, the newest first. */
export function find(docs: Doc[], query: string): Match[] {
  const terms = parse(query);
  if (!terms.length) return [...docs].sort((a, b) => flat(b.entry.props.added).localeCompare(flat(a.entry.props.added)) || a.title.localeCompare(b.title)).map((doc) => ({ doc, score: 0 }));
  // An ISBN with 10 digits, or with spaces, is still the same book.
  const code = toCode(query);
  const whole = fold(query);
  const all = docs.flatMap((doc): Match[] => {
    if (code) return doc.codes.includes(code) ? [{ doc, score: 100 }] : [];
    const text = doc.text ? ` ${doc.text}` : "";
    let score = 0;
    let onlyText = "";
    let guess = false;
    for (const t of terms) {
      const n = t.field ? inField(doc, t) : anywhere(doc, t, text);
      if (t.not ? n > (t.field ? 0 : 3) : !n) return [];
      if (n === 0.5) onlyText ||= t.words.join(" ");
      if (!t.not) score += n;
      if (!t.not && !t.field && n > 0.5 && !anywhere(doc, t, text, 4)) guess = true;
    }
    if (doc.title === whole) score += 20;
    else if (doc.title.startsWith(whole)) score += 10;
    return [{ doc, score, guess, ...(onlyText ? { snippet: snippet(doc.entry.text ?? "", onlyText) } : {}) }];
  });
  // A typing mistake is only assumed if nothing fits as it was typed.
  const sure = all.filter((m) => !m.guess);
  return (sure.length ? sure : all)
    .sort((a, b) => b.score - a.score || a.doc.title.length - b.doc.title.length || a.doc.title.localeCompare(b.doc.title));
}

function snippet(text: string, want: string): string {
  const line = text.split("\n").find((l) => ` ${fold(l)}`.includes(` ${want}`)) ?? "";
  const list = line.trim().split(/\s+/);
  const at = Math.max(0, list.findIndex((w) => fold(w).startsWith(want.split(" ")[0])));
  const part = list.slice(Math.max(0, at - 6), at + 10).join(" ");
  return `${at > 6 ? "…" : ""}${part}${at + 10 < list.length ? "…" : ""}`;
}

// Duplicates

export interface Duplicate {
  /** What makes it one, in words. */
  why: string;
  entries: Entry[];
}

/** Things that are there more than once: several copies in one note, or several notes for one thing. */
export function duplicates(entries: Entry[]): Duplicate[] {
  const out: Duplicate[] = entries.filter((e) => copiesOf(e.props) > 1).map((e) => ({ why: t`${copiesOf(e.props)} copies`, entries: [e] }));
  const group = (key: (e: Entry) => string | null): Entry[][] => {
    const all = new Map<string, Entry[]>();
    for (const e of entries) {
      const k = key(e);
      if (k) all.set(k, [...(all.get(k) ?? []), e]);
    }
    return [...all.values()].filter((g) => g.length > 1);
  };
  const codeOf = (e: Entry) => toCode(e.props.isbn) ?? toCode(e.props.barcode);
  const said = new Set<Entry>();
  for (const g of group(codeOf)) {
    out.push({ why: t`Same ${toCode(g[0].props.isbn) ? t("ISBN") : t("barcode")} in ${g.length} notes`, entries: g });
    g.forEach((e) => said.add(e));
  }
  for (const g of group((e) => {
    const [title, by] = [fold(flat(e.props.title ?? e.name)), fold(creators(e.props, e.kind)[0] ?? "")];
    // Remakes share a title. Without a name or a year there is no telling.
    const other = KIND[e.kind].like === "movie" ? flat(e.props.year) : by;
    return title && other ? `${e.kind}|${title}|${other}|${isPrint(e.kind) ? flat(e.props.volume) : ""}` : null;
  })) {
    if (g.every((e) => said.has(e)) && new Set(g.map(codeOf)).size === 1) continue;
    const who = KIND[g[0].kind].like === "movie" ? t("year") : small(t(KIND[g[0].kind].creatorLabel));
    const editions = new Set(g.map(codeOf).filter(Boolean)).size > 1;
    out.push({ why: t`Same title and ${who} in ${g.length} notes${editions ? t(", with different codes") : ""}`, entries: g });
  }
  // Notes that share an id, such as a copied one, only show once elsewhere.
  for (const g of group((e) => (typeof e.props.bookId === "string" && !codeOf(e) ? bookId(e.props) : null))) if (!out.some((d) => g.every((e) => d.entries.includes(e)))) out.push({ why: t`The same item in ${g.length} notes`, entries: g });
  return out.sort((a, b) => KINDS.indexOf(a.entries[0].kind) - KINDS.indexOf(b.entries[0].kind));
}
