import { strToU8, zipSync, Zippable } from "fflate";
import { fold } from "./book";
import { Separator, writeCsv } from "./files/csv";
import { writeSqlite } from "./files/sqlite";
import { Cell, Table, unique, utf8 } from "./files/table";
import { writeXlsx } from "./files/xlsx";
import { KIND, Kind, KINDS } from "./kinds";
import { keyFor, parseKey } from "./purchase";
import type { Props } from "./sync-core";
import { t } from "./words";

export const OPS = { contains: "contains", is: "is", not: "is not", least: "is at least", most: "is at most", filled: "is filled in", empty: "is empty" } as const;
export type Op = keyof typeof OPS;
export interface Filter {
  prop: string;
  op: Op;
  value: string;
}

interface FormatInfo {
  name: string;
  about: string;
  extension: string;
  /** Has a fixed layout, so the choice of details doesn't matter. */
  fixed?: boolean;
  /** Keeps covers inside, instead of next to it in a zip. */
  holdsCovers?: boolean;
  /** What another app expects to be in it. */
  only?: { kind: Kind; statuses: string[] };
}
export const FORMATS = {
  xlsx: { name: "Excel", about: "A workbook with a sheet for each type. Also opens in Google Sheets, Numbers and LibreOffice.", extension: "xlsx" },
  csv: { name: "CSV", about: "One plain table that almost every app can read.", extension: "csv" },
  sqlite: { name: "SQLite", about: "A database with a table for each type.", extension: "sqlite", holdsCovers: true },
  json: { name: "JSON", about: "For scripts and other apps. Lists stay lists.", extension: "json" },
  html: { name: "Web page", about: "A list to look at, share or print. Opens in any browser.", extension: "html", holdsCovers: true },
  md: { name: "Markdown", about: "Tables for a note.", extension: "md" },
  notes: { name: "Notes", about: "A zip with the notes and covers themselves, to unpack in another vault.", extension: "zip", fixed: true, holdsCovers: true },
  goodreads: { name: "Goodreads", about: "Books, laid out so that Goodreads, StoryGraph and others can import them.", extension: "csv", fixed: true, only: { kind: "book", statuses: [] } },
  letterboxd: { name: "Letterboxd", about: "Movies for Letterboxd's import page. It marks everything in the file as watched.", extension: "csv", fixed: true, only: { kind: "movie", statuses: ["watched"] } },
} satisfies Record<string, FormatInfo>;
export type Format = keyof typeof FORMATS;
export const formatInfo = (f: Format): FormatInfo => FORMATS[f];

/** Everything about an export that can be saved and run again. */
export interface Plan {
  kinds: Kind[];
  /** Empty means all. "" stands for things without a status. */
  statuses: string[];
  filters: Filter[];
  /** In this order. null means all there are. */
  columns: string[] | null;
  sort: string;
  down: boolean;
  format: Format;
  covers: boolean;
  separator: Separator;
  /** The version that made it, since there are more kinds than three. */
  since?: number;
}
export interface SavedPlan {
  name: string;
  plan: Plan;
}

/** Something in the library, ready to be exported. */
export interface Entry {
  path: string;
  name: string;
  kind: Kind;
  props: Props;
  /** The whole note. Only read if it is needed. */
  content?: string;
  text?: string;
  cover?: { path: string; data: Uint8Array };
}

/** Not properties, but they can be exported as if they were. */
export const NOTE = "@note";
export const TEXT = "@text";

export const defaultPlan = (separator: Separator): Plan => ({
  kinds: [...KINDS], statuses: [], filters: [], columns: null, sort: "title", down: false, format: "xlsx", covers: false, separator, since: 6,
});

/** When "everything" was three kinds. */
const BEFORE = ["book", "movie", "music"];

/** From storage, so checked. */
export function readPlans(x: unknown): SavedPlan[] {
  if (!Array.isArray(x)) return [];
  const texts = (v: unknown) => (Array.isArray(v) ? v.filter((s): s is string => typeof s === "string") : []);
  return x.flatMap((s: { name?: unknown; plan?: Partial<Plan> } | null) => {
    const p = s?.plan;
    if (!p || typeof s?.name !== "string" || !s.name) return [];
    const plan: Plan = {
      kinds: !p.since && BEFORE.every((k) => texts(p.kinds).includes(k)) ? [...KINDS] : KINDS.filter((k) => texts(p.kinds).includes(k)),
      since: 6,
      statuses: texts(p.statuses),
      filters: (Array.isArray(p.filters) ? p.filters : []).filter((f) => f && typeof f.prop === "string" && f.op in OPS && typeof f.value === "string"),
      columns: Array.isArray(p.columns) ? texts(p.columns) : null,
      sort: typeof p.sort === "string" ? p.sort : "title",
      down: p.down === true,
      format: p.format && Object.keys(FORMATS).includes(p.format) ? p.format : "xlsx",
      covers: p.covers === true,
      separator: p.separator === ";" || p.separator === "\t" ? p.separator : ",",
    };
    return [{ name: s.name, plan }];
  });
}

// What gets exported

const statusOf = (e: Entry): string => String(e.props.status ?? "");

export function choose(entries: Entry[], plan: Plan): Entry[] {
  const chosen = entries.filter(
    (e) => plan.kinds.includes(e.kind) && (!plan.statuses.length || plan.statuses.includes(statusOf(e))) && plan.filters.every((f) => passes(e, f))
  );
  const order = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
  const key = (e: Entry) => cellOf(e, plan.sort);
  return chosen
    .map((e) => ({ e, k: key(e) }))
    .sort((a, b) => {
      const kinds = KINDS.indexOf(a.e.kind) - KINDS.indexOf(b.e.kind);
      if (kinds) return kinds;
      const [none, other] = [a.k === null || a.k === "", b.k === null || b.k === ""];
      if (none !== other) return none ? 1 : -1; // what has no value goes last, either way
      const by = typeof a.k === "number" && typeof b.k === "number" ? a.k - b.k : order.compare(String(a.k), String(b.k));
      return (plan.down ? -by : by) || order.compare(a.e.name, b.e.name);
    })
    .map(({ e }) => e);
}

function passes(e: Entry, { prop, op, value }: Filter): boolean {
  const raw = valueOf(e, prop);
  const values = [raw].flat().filter((v) => v !== null && v !== undefined && v !== "").map(plain);
  if (op === "filled") return values.length > 0;
  if (op === "empty") return !values.length;
  if (!value.trim()) return true; // still being typed
  const want = fold(value);
  const same = (v: string) => fold(v) === want || (Number.isFinite(number(value)) && number(v) === number(value));
  switch (op) {
    case "is": return values.some(same);
    case "not": return !values.some(same);
    case "contains": return values.some((v) => fold(v).includes(want));
    case "least":
    case "most":
      return values.some((v) => {
        const by = Number.isFinite(number(v)) && Number.isFinite(number(value)) ? number(v) - number(value) : v.localeCompare(value.trim());
        return op === "least" ? by >= 0 : by <= 0;
      });
  }
}
const number = (s: string): number => (s.trim() ? Number(s.trim().replace(",", ".")) : NaN);

// The details of each

const ORDER = [
  NOTE, "type", "title", "subtitle", "originalTitle", "authors", "directors", "creators", "artists", "translators", "cast", "series", "volume", "publisher", "studio", "network", "label", "year",
  "volumes", "issues", "chapters", "seasons", "episodes", "episodesPerSeason", "pages", "minutes",
  "format", "discs", "edition", "isbn", "barcode", "language", "genres", "stock", "received", "sellPrice", "buyPrice", "vat", "status", "rating", "progress", "progressIn", "owned", "started", "finished", "lentTo", "lentOn", "dueBack", "added", "copies", "price", "currency", "bought", "bill", "difference", "files", "cover", "url",
];

/** Every property that is used by at least one of them, in a sensible order. */
export function columnsOf(entries: Entry[]): string[] {
  const found = new Set<string>([NOTE]);
  for (const e of entries) for (const [k, v] of Object.entries(e.props)) if (v !== null && v !== undefined && v !== "" && !(Array.isArray(v) && !v.length)) found.add(k);
  const more = [...found].flatMap((k) => (ORDER.includes(k) ? [] : (parseKey(k) ?? []))).sort((a, b) => a.copy - b.copy || ORDER.indexOf(a.field) - ORDER.indexOf(b.field)).map((x) => keyFor(x.field, x.copy));
  const known = ORDER.flatMap((k) => [...(found.has(k) ? [k] : []), ...(k === "difference" ? more : [])]);
  const last = ["big", "bookId"].filter((k) => found.has(k));
  return [...known, ...[...found].filter((k) => !ORDER.includes(k) && !more.includes(k) && !last.includes(k)).sort(), ...last, TEXT];
}

/** Without a choice, everything except the text of the notes and what only Raf needs. */
export const usualColumns = (all: string[]): string[] => all.filter((c) => ![TEXT, NOTE, "big", "bookId", "received", "soldAs"].includes(c));

const LABELS: Record<string, string> = { series: "Series||of books", volume: "Volume||number", buyPrice: "Buy price||column", type: "Type||column", [NOTE]: "Note", [TEXT]: "Text", isbn: "ISBN", url: "Link", cast: "Cast", bookId: "Raf ID", big: "Bigger case", bought: "Date bought", difference: "Tags of copy 1", episodesPerSeason: "Episodes per season", progressIn: "Progress in", stock: "In stock", received: "Ever received", vat: "VAT", soldAs: "Sold as", unavailable: "Unavailable since" };
export function columnLabel(id: string): string {
  if (LABELS[id]) return t(LABELS[id]);
  const [, name, copy = ""] = id.match(/^(.*?)( \d+)?$/) ?? ["", id];
  const words = name.replace(/(\p{Ll})(\p{Lu})/gu, (_, a: string, b: string) => `${a} ${b.toLowerCase()}`);
  return words ? t(words[0].toUpperCase() + words.slice(1)) + copy : id;
}
/** The same for databases and scripts, which would rather have the property's own name. */
const plainName = (id: string): string => id.replace(/^@/, "");

function valueOf(e: Entry, column: string): unknown {
  if (column === NOTE) return e.name;
  if (column === TEXT) return e.text ?? "";
  return Object.prototype.hasOwnProperty.call(e.props, column) ? e.props[column] : null;
}

/** Links lose their brackets, and anything that isn't text or a number becomes text. */
function plain(v: unknown): string {
  if (v && typeof v === "object") return JSON.stringify(v);
  return String(v).replace(/^!?\[\[([^\]|]*)(?:\|([^\]]*))?\]\]$/, (_, path: string, name?: string) => name ?? path);
}

export function cellOf(e: Entry, column: string): Cell {
  const v = valueOf(e, column);
  if (v === null || v === undefined || v === "") return null;
  if (Array.isArray(v)) return v.filter((x) => x !== null && x !== undefined).map(plain).join(", ") || null;
  // A code is a name, not an amount: Excel would show it as 9.78975E+12.
  if (typeof v === "boolean" || (typeof v === "number" && column !== "isbn" && column !== "barcode")) return v;
  return plain(v);
}

/** A table for each type, or one for everything. A type leaves out what only the others have. */
export function toTables(entries: Entry[], columns: string[], apart: boolean, name: (id: string) => string): Table[] {
  const groups = apart ? KINDS.map((k) => ({ name: t(KIND[k].many), list: entries.filter((e) => e.kind === k) })).filter((g) => g.list.length) : [{ name: t("Library"), list: entries }];
  const used = (list: Entry[], c: string) => list.some((e) => cellOf(e, c) !== null);
  return groups.map((g) => {
    const own = columns.filter((c) => (apart && c === "type" ? false : used(g.list, c) || !used(entries, c)));
    return { name: g.name, columns: unique(own.map(name)), rows: g.list.map((e) => own.map((c) => cellOf(e, c))) };
  });
}

// The file

/** `entries` were chosen already. Their text and covers need to be there if the plan asks for them. */
export function build(plan: Plan, entries: Entry[], title: string): { extension: string; data: Uint8Array } {
  const { format } = plan;
  const info = formatInfo(format);
  const covers = plan.covers && !info.fixed;
  const columns = plan.columns ?? usualColumns(columnsOf(entries));
  const files: Zippable = {};

  if (format === "notes") {
    for (const e of entries) {
      files[e.path] = strToU8(e.content ?? "");
      if (e.cover) files[e.cover.path] = [e.cover.data, { level: 0 }];
    }
    return { extension: "zip", data: zipSync(files) };
  }
  // In a zip, covers have a folder of their own, and the table says which is whose.
  if (covers && !info.holdsCovers) {
    const names = new Map<string, string>();
    const taken = new Set<string>();
    entries = entries.map((e) => {
      if (!e.cover) return e;
      let name = names.get(e.cover.path);
      if (!name) {
        const [, stem, end] = e.cover.path.split("/").pop()?.match(/^(.*?)(\.[^.]*)?$/) ?? ["", "Cover", ""];
        for (let n = 1; !name || taken.has(name.toLowerCase()); n++) name = `Covers/${stem}${n > 1 ? ` ${n}` : ""}${end ?? ""}`;
        taken.add(name.toLowerCase());
        names.set(e.cover.path, name);
        files[name] = [e.cover.data, { level: 0 }];
      }
      return { ...e, props: { ...e.props, cover: name } };
    });
  }
  const listed = covers && Object.keys(files).length && !columns.includes("cover") ? [...columns, "cover"] : columns;
  const data = write(plan, entries, listed, title);
  if (!Object.keys(files).length) return { extension: info.extension, data };
  return { extension: "zip", data: zipSync({ [`${title}.${info.extension}`]: data, ...files }) };
}

const BOM = "\ufeff"; // tells Excel that it is UTF-8, or ş and ğ come out wrong

function write(plan: Plan, entries: Entry[], columns: string[], title: string): Uint8Array {
  switch (plan.format) {
    case "xlsx": {
      const tables = toTables(entries, columns, true, columnLabel);
      return writeXlsx(tables.length ? tables : [{ name: t("Library"), columns: columns.map(columnLabel), rows: [] }]);
    }
    case "csv": return utf8(BOM + writeCsv(toTables(entries, columns, false, columnLabel)[0], plan.separator));
    case "goodreads": return utf8(writeCsv(goodreads(entries)));
    case "letterboxd": return utf8(writeCsv(letterboxd(entries)));
    case "json": return utf8(JSON.stringify(entries.map((e) => Object.fromEntries(columns.map((c) => [plainName(c), json(e, c)]).filter(([, v]) => v !== null && v !== undefined))), null, 2));
    case "sqlite": {
      const tables = toTables(entries, columns, true, plainName).map((t) => ({ ...t, name: t.name.toLowerCase() }));
      if (plan.covers) {
        const lists = KINDS.map((k) => entries.filter((e) => e.kind === k)).filter((l) => l.length);
        tables.forEach((t, i) => {
          t.columns = unique([...t.columns, "coverImage"]);
          t.rows = t.rows.map((r, n) => [...r, lists[i][n].cover?.data ?? null]);
        });
      }
      return writeSqlite(tables);
    }
    case "html": return utf8(webPage(entries, columns, title, plan.covers));
    case "md": return utf8(markdown(toTables(entries, columns, true, columnLabel), title));
    default: throw new Error(`Unknown format ${plan.format}`);
  }
}

function json(e: Entry, column: string): unknown {
  const v = valueOf(e, column);
  return column === "cover" || column === "isbn" || column === "barcode" ? cellOf(e, column) : v;
}

const inCell = (c: Cell): string => (c === null || c instanceof Uint8Array ? "" : String(c));

function markdown(tables: Table[], title: string): string {
  const safe = (c: Cell) => inCell(c).replace(/\\/g, "\\\\").replace(/\|/g, "\\|").replace(/\r?\n/g, "<br>");
  const line = (cells: Cell[]) => `| ${cells.map(safe).join(" | ")} |`;
  return [`# ${title}`, ...tables.map((t) => [`## ${t.name}`, "", line(t.columns), line(t.columns.map(() => "---")), ...t.rows.map(line)].join("\n"))].join("\n\n") + "\n";
}

const escape = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const PAGE_STYLE = `:root{color-scheme:light dark}body{font:15px/1.5 system-ui,sans-serif;margin:2.5rem auto;max-width:1200px;padding:0 1.25rem}h1,h2{font-family:Georgia,serif;font-weight:500}h2{margin-top:2.5rem}.wide{overflow-x:auto}table{border-collapse:collapse;width:100%;font-size:.92em}th,td{text-align:left;vertical-align:top;padding:.5rem .75rem .5rem 0;border-bottom:1px solid #8883}th{font-weight:500;opacity:.65;white-space:nowrap}td{white-space:pre-line}.day{white-space:nowrap}img{display:block;width:56px;border-radius:3px}small{opacity:.65}@media print{body{margin:0;max-width:none}tr{break-inside:avoid}}`;

function webPage(entries: Entry[], columns: string[], title: string, covers: boolean): string {
  const shown = covers ? columns.filter((c) => c !== "cover") : columns;
  const cell = (c: Cell, column: string) => {
    const text = escape(inCell(c));
    return /^https?:\/\//.test(text) && column !== TEXT ? `<a href="${text}">${text.replace(/^https?:\/\/(www\.)?([^/]*).*$/, "$2")}</a>` : text;
  };
  const image = (e: Entry) => (e.cover ? `<img alt="" src="data:${mime(e.cover.path)};base64,${base64(e.cover.data)}">` : "");
  const parts = KINDS.map((kind) => {
    const list = entries.filter((e) => e.kind === kind);
    if (!list.length) return "";
    const own = shown.filter((c) => c !== "type" && list.some((e) => cellOf(e, c) !== null));
    const head = [...(covers ? [""] : []), ...own.map((c) => escape(columnLabel(c)))].map((h) => `<th>${h}</th>`).join("");
    const rows = list.map((e) => `<tr>${covers ? `<td>${image(e)}</td>` : ""}${own.map((c) => `<td${/^\d{4}-\d\d-\d\d$/.test(inCell(cellOf(e, c))) ? " class=day" : ""}>${cell(cellOf(e, c), c)}</td>`).join("")}</tr>`).join("\n");
    return `<h2>${KIND[kind].many} <small>${list.length}</small></h2>\n<div class="wide"><table><thead><tr>${head}</tr></thead><tbody>\n${rows}\n</tbody></table></div>`;
  });
  return `<!DOCTYPE html>\n<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(title)}</title><style>${PAGE_STYLE}</style></head>\n<body><h1>${escape(title)}</h1>\n${parts.filter(Boolean).join("\n")}\n</body></html>\n`;
}

const mime = (path: string): string => {
  const end = path.split(".").pop()?.toLowerCase() ?? "";
  return end === "jpg" ? "image/jpeg" : end === "svg" ? "image/svg+xml" : /^(jpeg|png|webp|gif|avif|bmp)$/.test(end) ? `image/${end}` : "application/octet-stream";
};
function base64(data: Uint8Array): string {
  let text = "";
  for (let i = 0; i < data.length; i += 0x8000) text += String.fromCharCode(...data.subarray(i, i + 0x8000));
  return btoa(text);
}

/** What stands under the heading "Review". */
export function reviewIn(text: string): string {
  const found = text.match(/^(#{1,6})[ \t]+(?:review|[iİ]nceleme|yorum)[ \t]*\r?$/im);
  if (found?.index === undefined) return "";
  const rest = text.slice(found.index + found[0].length);
  const end = rest.search(new RegExp(`^#{1,${found[1].length}}[ \\t]`, "m"));
  return (end < 0 ? rest : rest.slice(0, end)).trim();
}

const stars = (e: Entry): number => Math.min(5, Math.max(0, Number(e.props.rating) || 0));
const dayOf = (v: unknown): string => String(v ?? "").match(/^\d{4}-\d\d-\d\d/)?.[0] ?? "";

function goodreads(entries: Entry[]): Table {
  const shelf: Record<string, string> = { reading: "currently-reading", finished: "read", dropped: "did-not-finish" };
  const rows = entries.filter((e) => e.kind === "book").map((e): Cell[] => {
    const cell = (c: string) => cellOf(e, c);
    const [author, ...others] = [e.props.authors].flat().filter(Boolean).map(plain);
    const isbn = String(cell("isbn") ?? "");
    const day = (c: string) => dayOf(e.props[c]).replace(/-/g, "/");
    return [
      cell("title"), author ?? null, others.join(", ") || null, isbn.length === 10 ? isbn : null, isbn.length === 13 ? isbn : null, Math.round(stars(e)),
      cell("publisher"), cell("format"), cell("pages"), cell("year"), day("finished"), day("added"), shelf[statusOf(e)] ?? "to-read", reviewIn(e.text ?? "") || null,
    ];
  });
  return {
    name: "Goodreads", rows,
    columns: ["Title", "Author", "Additional Authors", "ISBN", "ISBN13", "My Rating", "Publisher", "Binding", "Number of Pages", "Year Published", "Date Read", "Date Added", "Exclusive Shelf", "My Review"],
  };
}

function letterboxd(entries: Entry[]): Table {
  const rows = entries.filter((e) => e.kind === "movie").map((e): Cell[] => [
    cellOf(e, "title"), cellOf(e, "year"), cellOf(e, "directors"), Math.round(stars(e) * 2) / 2 || null, dayOf(e.props.finished) || null, reviewIn(e.text ?? "") || null,
  ]);
  return { name: "Letterboxd", columns: ["Title", "Year", "Directors", "Rating", "WatchedDate", "Review"], rows };
}

/** Whether the notes themselves have to be read for this. */
export const needsText = (p: Plan): boolean =>
  formatInfo(p.format).fixed === true || p.sort === TEXT || (p.columns ?? []).includes(TEXT) || p.filters.some((f) => f.prop === TEXT);
export const needsCovers = (p: Plan): boolean => p.format === "notes" || (p.covers && !formatInfo(p.format).fixed);
