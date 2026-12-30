import { unzipSync } from "fflate";
import { BookData, fold, names, toCode, toEan13, toIsbn13, yearOf } from "./book";
import { columnLabel } from "./export";
import { readCsv } from "./files/csv";
import { readSqlite } from "./files/sqlite";
import { readText, Sheet } from "./files/table";
import { readXlsx } from "./files/xlsx";
import { isPrint, KIND, Kind, packaging, toKind } from "./kinds";
import { parseRate } from "./order";
import { codeOfCurrency, parseMoney } from "./purchase";
import { canLabel } from "./labels";
import type { ImportTemplate } from "./import-template";
import type { Props } from "./sync-core";
import { splitNote } from "./template";
import { inEnglish, inLanguage, t } from "./words";

/** One thing from a file, ready to be put in the library. */
export interface Incoming {
  kind: Kind;
  /** As they would stand in its note. */
  props: Props;
  code: string | null;
  /** The whole text of the note, review and all. */
  body?: string;
  review?: string;
  notes?: string;
  description?: string;
  /** An address, or the name of a picture that came with the file. */
  cover?: string;
  picture?: Uint8Array;
  /** From a shop's own list, whose prices and stock always count. */
  offer?: Offer;
  /** Whether to save the cover in the vault. Otherwise the settings decide. */
  download?: boolean;
}

/** What a shop's list says about something it sells. */
export interface Offer {
  /** How many there are now. */
  stock?: number;
  /** The day that the list is from. */
  asOf?: string;
  /** Whether sources can know it. */
  lookUp: boolean;
}

export interface Opened {
  /** The app that made it, if Raf knows it. */
  from: string | null;
  sheets: ImportSheet[];
  /** Pictures from a zip, by their path there. */
  pictures: Map<string, Uint8Array>;
}

export interface ImportSheet extends Sheet {
  on: boolean;
  /** For rows that don't say it themselves. */
  kind: Kind;
  /** For films that were watched, in a file that doesn't say so. */
  status?: "done" | "todo";
  /** What each column becomes: a field, "keep:" and the name of a property, or nothing. */
  fields: string[];
  template?: ImportTemplate;
}

export const TARGETS: Record<string, string> = {
  title: "Title", subtitle: "Subtitle", originalTitle: "Original title", creator: "Author, director or artist", moreCreators: "More authors", translators: "Translator", cast: "Cast",
  maker: "Publisher, studio or label", year: "Year", pages: "Pages", minutes: "Minutes", format: "Format", discs: "Discs", edition: "Edition", code: "ISBN or barcode", language: "Language",
  genres: "Genres", type: "Type", status: "Status", shelves: "Shelves or tags", rating: "Rating", progress: "Progress", started: "Started", finished: "Finished", lentTo: "Lent to", lentOn: "Lent on", dueBack: "Due back", added: "Added",
  description: "Description", review: "Review", notes: "Notes", body: "Text of the note", cover: "Cover", url: "Link", big: "Bigger case", copies: "Copies", price: "Price", currency: "Currency", bought: "Date bought", difference: "Tags of the copy", bookId: "Raf ID",
  stock: "In stock", sellPrice: "Sell price", buyPrice: "Buy price", vat: "VAT",
};

/** Names of columns, in English and Turkish, without accents and signs. */
const NAMES: Record<string, string> = Object.fromEntries(
  Object.entries({
    title: "title|name|book title|movie title|film title|album|album title|kitap|kitap adi|kitabin adi|eser|eser adi|baslik|film|film adi|filmin adi|album adi|ad|adi|isim",
    subtitle: "subtitle|alt baslik",
    originalTitle: "original title|original name|originaltitle|orijinal adi|orijinal ad|ozgun adi",
    creator: "author|authors|author s|primary author|main author|writer|director|directors|artist|artists|creator|creators|by|yazar|yazari|yazarlar|yazar adi|yonetmen|yonetmeni|sanatci|grup",
    moreCreators: "additional authors|secondary author|secondary authors|other authors|co authors",
    translators: "translator|translators|cevirmen|ceviren|cevirmenler",
    cast: "cast|actors|stars|oyuncular",
    maker: "publisher|publishers|studio|label|record label|yayinevi|yayin evi|yayinci|studyo|yapimci|plak sirketi",
    year: "year|year published|publication year|published|release year|released|release date|publication date|original publication year|yil|yili|basim yili|yayin yili|yapim yili|baski yili",
    pages: "pages|page count|number of pages|sayfa|sayfa sayisi",
    minutes: "minutes|runtime|runtime mins|running time|duration|length|sure|suresi|dakika",
    format: "format|binding|media|media type|medium|cilt|bicim|kapak turu",
    discs: "discs|disc count|number of discs|disk|disk sayisi",
    edition: "edition|baski|basim",
    code: "isbn13|isbn 13|ean isbn13|isbn|isbn10|isbn 10|isbn uid|isbns|ean|ean13|upc|barcode|barkod|barkod no|upc ean|isbn no|code|kod",
    language: "language|languages|dil|dili",
    genres: "genre|genres|category|categories|subjects|tur|turu|turler|kategori|konu",
    type: "type|title type|item type|tip|tipi",
    status: "status|read status|exclusive shelf|reading status|durum|durumu|okuma durumu",
    shelves: "bookshelves|tags|collections|collectionfolder|etiketler|etiket",
    rating: "rating|my rating|your rating|star rating|puan|puanim|yildiz",
    progress: "progress|current page|ilerleme|kalinan sayfa",
    started: "started|date started|start date|baslama tarihi|baslangic|baslangic tarihi",
    finished: "finished|date read|last date read|date finished|finish date|end date|watched date|watcheddate|date watched|bitis tarihi|bitirme tarihi|okuma tarihi|izleme tarihi",
    lentTo: "lent to|loaned to|borrower|borrowed by|odunc verilen|odunc alan",
    lentOn: "lent on|date lent|loan date|date loaned|odunc tarihi",
    dueBack: "due back|due date|return date|geri gelecek",
    added: "added|date added|created|entry date|eklenme tarihi|eklendi",
    description: "description|summary|synopsis|blurb|aciklama|ozet|arka kapak",
    review: "review|my review|inceleme|yorum|yorumum",
    notes: "notes|note|private notes|private note|private comment|comment|comments|not|notlar|notlarim",
    body: "text",
    cover: "cover|cover url|cover image|coverimage|image|image url|poster|thumbnail|kapak|kapak resmi",
    url: "url|link|letterboxd uri|baglanti",
    big: "big|bigger case",
    copies: "copies|owned copies|number of copies|quantity|qty|count|adet|kopya|kopya sayisi",
    price: "price|purchase price|price paid|paid|cost|fiyat|fiyati|alis fiyati|satin alma fiyati|ucret|ucreti|tutar",
    currency: "currency|para birimi",
    bought: "bought|date bought|purchase date|purchased|date purchased|original purchase date|acquired|date acquired|alis tarihi|alinma tarihi|satin alma tarihi",
    stock: "stock|in stock|stok|stok adedi|stok miktari|stokta|mevcut",
    sellPrice: "sell price|sellprice|selling price|sale price|satis fiyati|etiket fiyati",
    buyPrice: "buy price|buyprice|buying price|cost price",
    vat: "vat|vat rate|kdv|kdv orani",
    difference: "difference|tags of copy 1|copy tags|kopya etiketleri",
    bookId: "raf id|bookid",
  }).flatMap(([field, list]) => list.split("|").map((name) => [name, field]))
);

/** Apps whose files have a layout of their own, which shows in the names of its columns. */
const APPS: { name: string; signs: string[]; kind: Kind; fields?: Record<string, string>; status?: "done" }[] = [
  { name: "Goodreads", signs: ["exclusive shelf", "my rating"], kind: "book" },
  { name: "StoryGraph", signs: ["read status", "star rating"], kind: "book", fields: { contributors: "", "dates read": "", owned: "" } },
  { name: "Letterboxd", signs: ["letterboxd uri"], kind: "movie", status: "done", fields: { date: "added", tags: "shelves" } },
  { name: "Letterboxd", signs: ["watcheddate"], kind: "movie", status: "done" },
  { name: "IMDb", signs: ["const", "title type"], kind: "movie", fields: { "date rated": "finished", "imdb rating": "", created: "added" } },
  { name: "Discogs", signs: ["release id", "artist"], kind: "music", fields: { catalog: "", "collection media condition": "keep:condition", "collection notes": "notes" } },
  { name: "LibraryThing", signs: ["primary author", "book id"], kind: "book", fields: { media: "format", date: "year", isbn: "code", isbns: "code", publication: "maker", summary: "", "page count": "pages" } },
];

/** What other apps write that says nothing about the user or the thing itself. */
const NOISE = /^(average rating|book id|id|release id|work id|const|num votes|imdb rating|author l f|bookshelves with positions|read count|times read|spoiler|position|note|note name|rewatch|title type|content warnings?.*|moods|pace|character .*|strong .*|loveable .*|diverse .*|flawed .*)$/;

// Opening a file

/** The property that tells two listings of one book apart: the code of the template, and the shop's own number. */
export const listingOf = (props: Props | undefined | null): string | undefined => (typeof props?.listing === "string" && props.listing.trim() ? props.listing.trim() : undefined);

const isRowOfNames = (line: string[]): boolean => !line.some((c) => toCode(c)) && line.some((c) => NAMES[fold(c)]);

/** `library` are the names of properties that notes here have already. */
export function openFile(name: string, data: Uint8Array, library: string[] = [], template?: ImportTemplate): Opened {
  const pictures = new Map<string, Uint8Array>();
  const sheets = read(name, data, pictures, 0, template).filter((s) => s.rows.length);
  if (template) {
    const fitting = sheets.map((s): ImportSheet => ({ ...s, template, fields: s.columns.map((c) => template.columns[fold(c)] ?? ""), on: true, kind: "book" })).filter((s) => s.fields.some((f) => f === "title" || f === "code"));
    const wants = Object.values(template.columns).filter((f) => f === "listing" || f === "stock" || f === "sellPrice");
    // Without its numbers or prices, everything would come in wrong rather than not at all.
    const ready = fitting.filter((s) => wants.every((f) => s.fields.includes(f)));
    if (!ready.length) throw new Error(t`This file doesn't fit the template “${template.name}”. Its columns have other names.`);
    return { from: template.name, sheets: ready, pictures };
  }
  let from: string | null = null;
  const ready = sheets.map((s): ImportSheet => {
    const heads = s.columns.map((c) => fold(c));
    const app = APPS.find((a) => a.signs.every((x) => heads.includes(x)));
    from ??= app?.name ?? null;
    const fields = s.columns.map((c, i) => target(c, s.rows.slice(0, 200).map((r) => r[i]), app, library));
    const known = fields.includes("title") || fields.includes("code");
    return { ...s, fields, on: known, kind: app?.kind ?? kindOf(s.name) ?? "book", status: /watchlist|wishlist/i.test(s.name) ? "todo" : app?.status };
  });
  // Without any names of columns at all, the first one has to be the title.
  if (ready.length === 1 && !ready[0].on && ready[0].fields.length) {
    ready[0].on = true;
    if (ready[0].fields.every((f) => !f || f.startsWith("keep:"))) ready[0].fields[0] = "title";
  }
  return { from, sheets: ready, pictures };
}

function read(path: string, data: Uint8Array, pictures: Map<string, Uint8Array>, depth: number, template?: ImportTemplate): Sheet[] {
  const name = path.split("/").pop()?.replace(/\.[^.]*$/, "") ?? path;
  const start = String.fromCharCode(...data.subarray(0, 16));
  if (start.startsWith("SQLite format 3")) return readSqlite(data);
  if (start.startsWith("\xd0\xcf\x11\xe0")) throw new Error(t("This is an old Excel file (.xls). Open it in Excel or Google Sheets and save it as .xlsx or .csv."));
  if (start.startsWith("%PDF") || imageLike(start)) throw new Error(t("Raf can't read lists from a PDF or a picture."));
  if (start.startsWith("PK")) {
    if (depth > 1) return [];
    let total = 0;
    const files = unzipSync(data, {
      filter: (f) => {
        total += f.originalSize;
        if (total > 1_500_000_000) throw new Error(t("This zip is too big to open."));
        return !f.name.endsWith("/") && !/(^|\/)(__MACOSX|\.[^/]+)(\/|$)/.test(f.name);
      },
    });
    if (files["xl/workbook.xml"]) return readXlsx(files);
    if (files["content.xml"] && files.mimetype) throw new Error(t("Save this LibreOffice file as .xlsx or .csv first."));
    const paths = Object.keys(files);
    for (const p of paths) if (/\.(jpe?g|png|webp|gif)$/i.test(p)) pictures.set(p, files[p]);
    const notes = paths.filter((p) => /\.md$/i.test(p)).map((p) => ({ path: p, text: readText(files[p]) }));
    // Letterboxd also packs what was deleted, and lists that repeat the rest.
    const tables = paths.filter((p) => /\.(csv|tsv|txt|json|xlsx|sqlite3?|db)$/i.test(p) && !/(^|\/)(deleted|orphaned|likes|lists)\/|(^|\/)(profile|comments)\.csv$/i.test(p));
    return [...notesToSheet(notes), ...tables.flatMap((p) => read(p, files[p], pictures, depth + 1, template))];
  }
  const text = readText(data);
  if (/^\s*[[{]/.test(text.replace(/^\ufeff/, "")) && !/\.(csv|tsv|txt)$/i.test(path)) return readJson(text, name);
  if (/\.md$/i.test(path)) {
    const sheet = notesToSheet([{ path, text }]);
    if (sheet.length) return sheet;
    throw new Error(t("This note isn't about a book, movie or album."));
  }
  if (/^\s*</.test(text) || text.includes("\0")) throw new Error(t("Raf can't read this kind of file. Try Excel (.xlsx), CSV, JSON, SQLite or a zip of notes."));
  return [readCsv(text, name, (line) => isRowOfNames(line) || (!!template && line.some((c) => fold(c) in template.columns)))];
}

const imageLike = (start: string): boolean => /^(\x89PNG|\xff\xd8|GIF8|RIFF)/.test(start);

function readJson(text: string, name: string): Sheet[] {
  let json: unknown;
  try {
    json = JSON.parse(text.replace(/^\ufeff/, ""));
  } catch {
    throw new Error(t("This JSON has a mistake in it, so it can't be read."));
  }
  const isRow = (x: unknown): x is Props => !!x && typeof x === "object" && !Array.isArray(x);
  const lists = Array.isArray(json) ? [[name, json] as const] : isRow(json) ? Object.entries(json).filter((e): e is [string, unknown[]] => Array.isArray(e[1])) : [];
  return lists.flatMap(([title, list]) => {
    const rows = list.map((x) => (typeof x === "string" || typeof x === "number" ? { [toCode(x) ? "isbn" : "title"]: x } : x)).filter(isRow);
    return rows.length ? [fromRows(title, rows)] : [];
  });
}

function fromRows(name: string, rows: Props[]): Sheet {
  const columns = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  return { name, columns, rows: rows.map((r) => columns.map((c) => (Object.prototype.hasOwnProperty.call(r, c) ? r[c] : null))) };
}

/** Raf's own notes, and those of other vaults if they have a type. */
function notesToSheet(notes: { path: string; text: string }[]): Sheet[] {
  const rows = notes.flatMap(({ path, text }): Props[] => {
    try {
      const { props, body } = splitNote(text);
      return toKind(props.type) ? [{ title: path.split("/").pop()?.replace(/\.md$/i, ""), ...props, text: body }] : [];
    } catch {
      return []; // a mistake in its properties
    }
  });
  return rows.length ? [fromRows("Notes", rows)] : [];
}

// What the columns mean

function kindOf(text: unknown): Kind | null {
  const s = fold(String(text ?? ""));
  if (/\b(manga\w*|manhwa|manhua)\b/.test(s)) return "manga";
  if (/\b(comics?|comic books?|graphic novels?|cizgi roman\w*)\b/.test(s)) return "comic";
  if (/\b(animes?|animeler)\b/.test(s)) return "anime";
  if (/\b(tvseries|tvminiseries|tv|series|tv ?shows?|dizi\w*)\b/.test(s) && !/\btv ?movie\b/.test(s)) return "series";
  if (/\b(books?|e ?books?|audiobooks?|kitap\w*|roman)\b/.test(s)) return "book";
  if (/\b(movies?|films?|filmler|dvds?|blu ?rays?|tv\w*|video)\b/.test(s)) return "movie";
  if (/\b(music|muzik\w*|albums?|albumler|cds?|vinyls?|lps?|plak\w*|songs?)\b/.test(s)) return "music";
  return null;
}

function target(column: string, sample: unknown[], app: (typeof APPS)[number] | undefined, library: string[]): string {
  const head = fold(column);
  const told = app?.fields?.[head];
  if (told !== undefined) return told;
  // Raf's own export writes "Column" for a property called "column".
  const english = inEnglish(column);
  const own = library.find((p) => p === column) ?? library.find((p) => [column, english].includes(inLanguage("en", () => columnLabel(p))));
  const known = NAMES[head] ?? NAMES[fold(english)];
  if (known && !(fold(english) === "note" && own === undefined && !sample.some((v) => String(v ?? "").length > 80))) return known;
  if (NOISE.test(head) || NOISE.test(fold(english))) return "";
  const filled = sample.filter((v) => v !== null && v !== undefined && v !== "");
  if (/^column \d+$/.test(head)) {
    // No names, so the values have to tell.
    if (!filled.length) return "";
    if (filled.filter((v) => toCode(v)).length > filled.length / 2) return "code";
    if (filled.every((v) => /^(1[5-9]|20)\d\d$/.test(String(v)))) return "year";
    return "";
  }
  if (app || !filled.length) return "";
  const name = own ?? (/^\p{Lu}\P{Lu}*$/u.test(english) ? english.toLocaleLowerCase("en") : english).trim();
  return canLabel(name) || ["tags", "aliases"].includes(name) ? `keep:${name}` : "";
}

// Rows to things

const isEmpty = (v: unknown): boolean => v === null || v === undefined || (typeof v === "string" && !v.trim()) || (Array.isArray(v) && !v.length);
const asText = (v: unknown): string => (Array.isArray(v) ? v.join(", ") : v && typeof v === "object" ? JSON.stringify(v) : String(v ?? "")).trim();

type Role = "todo" | "doing" | "done" | "dropped";
const ROLES: Record<Role, string[]> = {
  todo: ["to read", "to watch", "to listen", "want to read", "want to watch", "want", "tbr", "wishlist", "watchlist", "unread", "unwatched", "not started", "plan to read", "plan to watch", "okunacak", "okunmadi", "izlenecek", "izlenmedi", "dinlenecek"],
  doing: ["reading", "currently reading", "watching", "currently watching", "listening", "in progress", "started", "okunuyor", "okuyorum", "izleniyor", "izliyorum", "dinleniyor"],
  done: ["read", "finished", "watched", "seen", "listened", "completed", "complete", "done", "okundu", "okudum", "izlendi", "izledim", "dinlendi", "dinledim", "bitti", "bitirildi"],
  dropped: ["dropped", "did not finish", "dnf", "abandoned", "gave up", "birakildi", "yarim birakildi", "yarim kaldi", "yarida birakildi"],
};
export const roleOf = (status: unknown): Role | null => {
  const s = fold(asText(status));
  return (Object.keys(ROLES) as Role[]).find((r) => ROLES[r].includes(s)) ?? null;
};
export function statusFor(role: Role, kind: Kind): string {
  const { statuses, doing, done } = KIND[kind];
  const want = role === "doing" ? doing : role === "done" ? done : role === "dropped" ? "dropped" : statuses[0];
  return want && statuses.includes(want) ? want : statuses[0];
}

/** How the days in one column are written, as 03/04 can be in March or April. */
function dayReader(values: unknown[]): (v: unknown) => string | null {
  const parts = values.map((v) => asText(v).match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{4})/)).filter((m) => m !== null);
  const monthFirst = parts.some((m) => Number(m[2]) > 12) || (!parts.some((m) => Number(m[1]) > 12) && parts.some((m) => m[0].includes("/")) && new Intl.DateTimeFormat().formatToParts().findIndex((p) => p.type === "month") === 0);
  return (v) => {
    const s = asText(v);
    const [, y, mo, d] = s.match(/^(\d{4})[./-](\d{1,2})[./-](\d{1,2})/) ?? [];
    const [, a, b, year] = s.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{4})/) ?? [];
    let day = y ? [y, mo, d] : year ? [year, ...(monthFirst ? [a, b] : [b, a])] : null;
    if (!day && /[a-z]{3}/i.test(s)) {
      const t = new Date(s);
      if (!Number.isNaN(t.getTime()) && /\d{4}/.test(s)) day = [t.getFullYear(), t.getMonth() + 1, t.getDate()].map(String);
    }
    if (!day) return null;
    const iso = `${day[0]}-${day[1].padStart(2, "0")}-${day[2].padStart(2, "0")}`;
    const t = new Date(`${iso}T00:00:00Z`);
    return !Number.isNaN(t.getTime()) && t.toISOString().startsWith(iso) ? iso : null;
  };
}

function rate(v: unknown): { n: number; of?: number } | null {
  const s = asText(v).replace(",", ".");
  if (/[★⭐½]/u.test(s)) return { n: (s.match(/★|⭐/gu)?.length ?? 0) + (s.includes("½") ? 0.5 : 0), of: 5 };
  const m = s.match(/^(\d+(?:\.\d+)?)(?:\s*\/\s*(\d+))?/);
  return m ? { n: Number(m[1]), of: m[2] ? Number(m[2]) : undefined } : null;
}
/** To Raf's five stars. The highest one in a column shows what it counts to. */
function ratingReader(values: unknown[], app: string | null): (v: unknown) => number | null {
  const top = Math.max(0, ...values.map((v) => rate(v)?.n ?? 0));
  const scale = app === "IMDb" ? 10 : top <= 5 ? 5 : top <= 10 ? 10 : 100;
  return (v) => {
    const r = rate(v);
    return r && r.n > 0 ? Math.round(Math.min(5, (r.n / (r.of ?? scale)) * 5) * 4) / 4 : null;
  };
}

/** Whether a column has "Herbert, Frank" rather than two names. */
function isLastFirst(values: unknown[], app: string | null): boolean {
  if (app === "LibraryThing") return true;
  const all = values.filter((v): v is string => typeof v === "string" && !!v.trim());
  const like = all.filter((v) => /^[^\s,]+, [^,]+$/.test(v.trim()));
  return like.length >= 3 && like.length > all.length * 0.8;
}
function people(v: unknown, lastFirst: boolean): string[] {
  const list = Array.isArray(v) ? v.map(asText) : asText(v).split(/[;|\n]/.test(asText(v)) ? /\s*[;|\n]\s*/ : lastFirst ? /$^/ : /\s*,\s*(?!(?:jr|sr|ph\.?d|m\.?d|iii?)\b)/i);
  // Discogs numbers artists with the same name.
  const tidy = list.map((p) => p.replace(/^\[\[|\]\]$/g, "").replace(/ \(\d+\)$/, "")).map((p) => (lastFirst ? p.replace(/^([^,]+),\s*([^,]+)$/, "$2 $1") : p));
  return names(tidy) ?? [];
}

const LONG = /^\d[.,]\d+e\+?1[0-3]$/i;

/** Turns the rows of a table into things. `bad` counts codes that a spreadsheet has shortened beyond repair. */
export function toItems(sheet: ImportSheet, from: string | null, pictures: Opened["pictures"] = new Map()): { items: Incoming[]; bad: number } {
  const { fields, rows, template } = sheet;
  let bad = 0;
  const columnsFor = (field: string) => fields.flatMap((f, i) => (f === field ? [i] : []));
  const values = (field: string) => columnsFor(field).flatMap((i) => rows.map((r) => r[i]));
  const day = Object.fromEntries(["started", "finished", "lentOn", "dueBack", "added", "bought", "unavailable", "asOf"].map((f) => [f, dayReader(values(f))]));
  const rating = ratingReader(values("rating"), from);
  const lastFirst = isLastFirst(values("creator"), from);

  const items = rows.flatMap((row): Incoming[] => {
    /** The first column for a field that has something in it. */
    const get = (field: string): unknown => columnsFor(field).map((i) => row[i]).find((v) => !isEmpty(v) && !(v instanceof Uint8Array));
    const text = (field: string) => asText(get(field)) || undefined;
    const number = (field: string) => {
      const n = Number.parseInt(asText(get(field)).replace(/(\d)[.,](\d{3})\b/g, "$1$2"), 10);
      return n > 0 ? n : undefined;
    };
    const type = template?.types[fold(asText(get("type")))];
    let kind = type?.kind ?? kindOf(get("type")) ?? sheet.kind;
    const codes = columnsFor("code").map((i) => row[i]).filter((v) => !isEmpty(v));
    const read = codes.map(codeFrom);
    if (!read.some(Boolean) && codes.some((v) => LONG.test(asText(v)))) bad++;
    // An ISBN is always a book's.
    const isbn = read.find((c) => c && toIsbn13(c)) ?? null;
    const barcode = read.find((c) => c && !toIsbn13(c)) ?? null;
    if (isbn && !get("type") && !isPrint(kind)) kind = "book";
    let title = text("title")?.replace(/^\[\[|\]\]$/g, "");
    const code = isbn ?? barcode;
    // In a list of codes, what isn't one is most likely a title.
    if (!title && !code) title = codes.map(asText).find((s) => /\p{L}{2}/u.test(s) && !LONG.test(s));
    if (!title && !code) return [];
    if (title && !code && toCode(title)) return toItems({ ...sheet, fields: fields.map((f) => (f === "title" ? "code" : f)), rows: [row] }, from, pictures).items;

    const { creator, maker, formats } = KIND[kind];
    const props: Props = {};
    const put = (key: string, v: unknown) => {
      if (!isEmpty(v)) props[key] = v;
    };
    // Goodreads puts the series behind the title: "Dune (Dune, #1)".
    if (from === "Goodreads" && title) {
      const series = title.match(/^(.*\S)\s+\(([^()]*#[^()]*)\)$/);
      if (series) [, title] = series;
      put("series", series?.[2]);
    }
    put("title", title);
    for (const f of ["subtitle", "originalTitle", "edition", "language"]) put(f, text(f));
    const between = template?.people;
    const makers = people(between ? asText(get("creator")).split(between).join(";") : get("creator"), lastFirst);
    put(creator, names([...makers, ...people(get("moreCreators"), lastFirst)]));
    put("translators", people(get("translators"), lastFirst));
    if (KIND[kind].like === "movie") put("cast", people(get("cast"), false));
    const house = template ? text("maker")?.replace(/^['\s-]+/, "") : text("maker");
    // Some lists have the year there if they know no publisher.
    const slipped = template && !text("year") && /^(1[4-9]|20)\d\d$/.test(house ?? "");
    if (slipped) put("year", Number(house));
    else put(maker, house);
    if (!slipped) put("year", columnsFor("year").map((i) => yearOf(row[i])).find(Boolean));
    if (isPrint(kind)) put("pages", number("pages"));
    else put("minutes", minutes(text("minutes")));
    const pack = text("format");
    const known = pack && !isPrint(kind) ? packaging(`_ (${pack.replace(/[()[\]]/g, " ")})`) : {};
    put("format", isPrint(kind) ? pack && (/paper|mass|karton|ciltsiz/i.test(pack) ? "Paperback" : /hard|sert|ciltli/i.test(pack) ? "Hardcover" : /e-?book|kindle|digital|e-?kitap/i.test(pack) ? "E-book" : pack) : (known.format ?? formats.find((f) => fold(f) === fold(pack ?? "")) ?? (from === "Discogs" ? undefined : pack)));
    if (type?.format) props.format = type.format;
    put("discs", isPrint(kind) ? undefined : (number("discs") ?? known.discs));
    if (!props.edition) put("edition", known.edition);
    if (isbn) put("isbn", isbn);
    if (barcode) put("barcode", barcode);
    const list = (field: string) => names([get(field)].flat().flatMap((v) => asText(v).split(/\s*[,;|]\s*/)));
    put("genres", list("genres"));
    put("url", text("url")?.match(/^https?:\/\/\S+$/)?.[0]);
    if (get("big") === true || /^(true|yes|1|evet)$/i.test(text("big") ?? "")) props.big = true;
    if ((number("copies") ?? 1) > 1) put("copies", number("copies"));
    put("bookId", text("bookId"));
    const paid = parseMoney(get("price"));
    if (paid) {
      props.price = paid.price;
      put("currency", codeOfCurrency(get("currency")) ?? paid.currency);
    }

    put("sellPrice", parseMoney(get("sellPrice"))?.price);
    put("buyPrice", parseMoney(get("buyPrice"))?.price);
    if (!isEmpty(get("vat"))) put("vat", parseRate(asText(get("vat"))));
    // Only an inventory counts it.
    if (!isEmpty(get("stock")) && Number.isFinite(Number(asText(get("stock"))))) put("received", Math.floor(Number(asText(get("stock")))));
    put("difference", list("difference"));
    let offer: Offer | undefined;
    const listed = text("listing");
    if (template && listed) {
      props.listing = `${template.code}-${listed}`;
      const gone = /^(no|false|0|hayir|yok|n|h)$/.test(fold(text("available") ?? ""));
      const counted = isEmpty(get("stock")) ? undefined : Number(asText(get("stock")));
      const stock = gone ? 0 : counted !== undefined && Number.isFinite(counted) ? Math.max(0, Math.floor(counted)) : undefined;
      if (stock !== undefined) props.received = stock;
      if (gone) put("unavailable", day.unavailable(get("unavailable")));
      offer = { stock, asOf: day.asOf(get("asOf")) ?? undefined, lookUp: type?.lookUp !== false };
    }
    put("rating", rating(get("rating")));
    put("progress", number("progress"));
    put("lentTo", text("lentTo"));
    for (const f of ["started", "finished", "lentOn", "dueBack", "added", "bought"]) put(f, day[f](get(f)));
    const shelves = list("shelves") ?? [];
    const role = roleOf(get("status")) ?? shelves.map(roleOf).find(Boolean) ?? null;
    if (role) props.status = statusFor(role, kind);
    else if (text("status")) props.status = text("status");
    else if (sheet.status) props.status = statusFor(sheet.status, kind);
    else if (props.finished) props.status = statusFor("done", kind);
    // Goodreads counts re-reading, so there can be a date on something that is still being read.
    if (KIND[kind].doing && props.status === KIND[kind].doing) delete props.finished;
    put("shelves", names(shelves.filter((s) => !roleOf(s) && !/^(uncategorized|your library)$/i.test(s))));
    fields.forEach((f, i) => f.startsWith("keep:") && !(row[i] instanceof Uint8Array) && !(f.slice(5) in props) && put(f.slice(5), numeric(row[i])));

    const cover = text("cover")?.replace(/^!?\[\[|\]\]$/g, "").split("|")[0];
    const picture = columnsFor("cover").map((i) => row[i]).find((v): v is Uint8Array => v instanceof Uint8Array && v.length > 0) ?? (cover ? pictureFor(cover, pictures) : undefined);
    const prose = (field: string) => plainText(text(field));
    return [{ kind, props, code, body: text("body"), review: prose("review"), notes: prose("notes"), description: prose("description"), cover: cover && /^https?:\/\//.test(cover) ? (template ? cover.replace(/^http:/, "https:") : cover) : undefined, picture, ...(offer ? { offer } : {}) }];
  });
  return { items, bad };
}

/** As labels from the scanner do, so that they sort well. */
const numeric = (v: unknown): unknown => (typeof v === "string" && /^-?(0|[1-9]\d{0,8})$/.test(v.trim()) ? Number(v) : v);

/** Spreadsheets drop zeros at the start, and other apps wrap codes in signs so that they don't. */
function codeFrom(v: unknown): string | null {
  const s = asText(v).replace(/^="?|["[\]]/g, "").trim();
  for (const part of [s, ...s.split(/[\s,;/|]+/)]) {
    const code = toCode(part) ?? (/^\d{7,9}[\dXx]?$/.test(part) && part.length < 10 ? toIsbn13(part.padStart(10, "0")) : null);
    if (code) return code;
  }
  return null;
}

function minutes(s: string | undefined): number | undefined {
  if (!s) return undefined;
  const [, h, m] = s.match(/^(?:(\d+)\s*(?:h|hr|sa|:)\D*)?(\d+)?/i) ?? [];
  const n = Number(h ?? 0) * 60 + Number(m ?? 0);
  return n > 0 && n < 6000 ? n : undefined;
}

const pictureFor = (cover: string, pictures: Map<string, Uint8Array>): Uint8Array | undefined => {
  const file = cover.split("/").pop();
  return pictures.get(cover) ?? [...pictures].find(([path]) => path.endsWith(`/${cover}`) || path.split("/").pop() === file)?.[1];
};

/** Goodreads writes reviews with a little HTML. */
const plainText = (s: string | undefined): string | undefined =>
  s?.replace(/<br\s*\/?>/gi, "\n").replace(/<\/?(?:i|em)>/gi, "*").replace(/<\/?(?:b|strong)>/gi, "**").replace(/<\/?[a-z][^<>]*>/gi, "").replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&").trim() || undefined;

// Into a note

/** The part of it that sources know too. */
export function toBook({ kind, props, description, cover }: Incoming): BookData {
  const text = (k: string) => (typeof props[k] === "string" || typeof props[k] === "number" ? String(props[k]) : undefined);
  const list = (k: string) => (isEmpty(props[k]) ? undefined : [props[k]].flat().map(String));
  const number = (k: string) => Number(props[k]) || undefined;
  const { creator, maker } = KIND[kind];
  const all: BookData = {
    source: "", kind, title: text("title"), subtitle: text("subtitle"), originalTitle: text("originalTitle"), authors: list(creator), translators: list("translators"), cast: list("cast"),
    publisher: text(maker), year: number("year"), pages: number("pages"), minutes: number("minutes"), format: text("format"), discs: number("discs"), edition: text("edition"),
    series: text("series"), volume: number("volume"), volumes: number("volumes"), issues: number("issues"), chapters: number("chapters"), seasons: number("seasons"), episodes: number("episodes"),
    big: props.big === true || undefined, isbn: toIsbn13(props.isbn) ?? undefined, barcode: toEan13(props.barcode) ?? undefined, language: text("language"), genres: list("genres"),
    description, url: text("url"), cover,
  };
  return Object.fromEntries(Object.entries(all).filter(([, v]) => v !== undefined)) as unknown as BookData;
}

const CARD = "```raf\n```";

/** Puts what someone wrote under its heading, after what is there. Nothing gets written twice. */
export function putUnder(body: string, heading: string, text: string | undefined): string {
  if (!text || body.includes(text)) return body;
  const lines = body.trimEnd().split("\n");
  // The template may have been made in the other language.
  const same = [heading, inLanguage("tr", () => t(heading))].join("|");
  const at = lines.findIndex((l) => new RegExp(`^#{1,6}\\s+(?:${same})\\s*$`, "i").test(l));
  if (at < 0) return `${lines.join("\n")}\n\n## ${t(heading)}\n\n${text}\n`.trimStart();
  const next = lines.findIndex((l, i) => i > at && /^#{1,6}\s/.test(l));
  const [before, after] = next < 0 ? [lines, []] : [lines.slice(0, next), lines.slice(next)];
  return [before.join("\n").trimEnd(), "", text, ...(after.length ? ["", ...after] : [""])].join("\n").replace(/\n*$/, "\n");
}

export const bodyFor = (item: Incoming, made: string): string => {
  const body = item.body === undefined ? made : /^```raf\b/m.test(item.body) ? item.body : `${CARD}\n\n${item.body}\n`;
  return putUnder(putUnder(body, "Review", item.review), "Notes", item.notes);
};

export type Clash = "fill" | "update" | "skip" | "copy";

/** What changes on something that is there already. What was written in the note always stays. */
export function changesFor(have: Props, item: Incoming, how: Clash): Props {
  const out: Props = {};
  for (const [k, v] of Object.entries(item.props)) {
    if (["type", "cover", "bookId", "added", "isbn", "barcode"].includes(k) && !(k === "barcode" && !isPrint(item.kind) && isEmpty(have[k]))) continue;
    // A new note starts at "to read" and page 0, which nobody chose.
    const untouched = isEmpty(have[k]) || (k === "status" && roleOf(have[k]) === "todo") || (k === "progress" && !have[k]);
    if ((how === "update" || untouched) && JSON.stringify(have[k]) !== JSON.stringify(v)) out[k] = v;
  }
  return out;
}
