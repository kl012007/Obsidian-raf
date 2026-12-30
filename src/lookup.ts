import { BookData, codeOf, fold, isTurkishIsbn, mergeBooks, MergedBook, sameWork, toIsbn13, withCode } from "./book";
import { isPrint, Kind, KIND, KINDS } from "./kinds";
import { Provider, PROVIDERS, providersOf } from "./providers";

export interface SourceSetting {
  id: string;
  on: boolean;
}

/** In rank order for each kind: earlier sources win when several know the same field. */
export type Sources = Record<Kind, SourceSetting[]>;

export interface LookupOptions {
  sources: Sources;
  /** Ranks Turkish stores last for books that aren't Turkish. */
  smartTurkish: boolean;
  keyFor(id: string): string;
}

export type SourceState = "found" | "nothing" | "failed" | "needs key";
export interface SourceReport {
  name: string;
  state: SourceState;
  error?: string;
}

/** Keeps the saved order, drops sources that no longer exist and adds new ones at the end. */
export function normalizeSources(saved: unknown): Sources {
  const all = (saved ?? {}) as Partial<Record<Kind, unknown>>;
  return Object.fromEntries(KINDS.map((kind) => {
    const out: SourceSetting[] = [];
    const list = all[kind];
    for (const s of Array.isArray(list) ? (list as Partial<SourceSetting>[]) : []) {
      if (providersOf(kind).some((p) => p.id === s?.id) && !out.some((o) => o.id === s.id)) out.push({ id: s.id as string, on: s.on !== false });
    }
    for (const p of providersOf(kind)) if (!out.some((o) => o.id === p.id)) out.push({ id: p.id, on: true });
    return [kind, out];
  })) as Sources;
}

export function ranked(opts: LookupOptions, kind: Kind = "book", isbn?: string): Provider[] {
  const list = opts.sources[kind].filter((s) => s.on).flatMap((s) => PROVIDERS.find((p) => p.id === s.id) ?? []);
  if (!isbn || !opts.smartTurkish || isTurkishIsbn(isbn)) return list;
  return [...list.filter((p) => !p.turkish), ...list.filter((p) => p.turkish)];
}

async function ask<T>(
  providers: Provider[],
  opts: LookupOptions,
  run: (p: Provider, key: string) => Promise<T>,
  isHit: (r: T) => boolean
): Promise<{ results: { provider: Provider; result: T }[]; report: SourceReport[] }> {
  const results: { provider: Provider; result: T }[] = [];
  const report = await Promise.all(
    providers.map(async (provider): Promise<SourceReport> => {
      const { name } = provider;
      const key = provider.key ? opts.keyFor(provider.id) : "";
      if (provider.key?.required && !key) return { name, state: "needs key" };
      try {
        const result = await run(provider, key);
        if (!isHit(result)) return { name, state: "nothing" };
        results.push({ provider, result });
        return { name, state: "found" };
      } catch (e) {
        return { name, state: "failed", error: e instanceof Error ? e.message : String(e) };
      }
    })
  );
  results.sort((a, b) => providers.indexOf(a.provider) - providers.indexOf(b.provider));
  return { results, report };
}

export interface LookupResult extends MergedBook {
  report: SourceReport[];
}

/** Asks every source at once and combines the answers. `book` has no title if nobody knew the ISBN. */
export async function lookupIsbn(isbn: string, opts: LookupOptions): Promise<LookupResult> {
  const { results, report } = await ask(
    ranked(opts, "book", isbn).filter((p) => p.byIsbn), opts, async (p, key) => (await p.byIsbn?.(isbn, key)) ?? null, (b) => !!b?.title
  );
  const merged = mergeBooks(results.flatMap((r) => r.result ?? []));
  merged.book.isbn = isbn;
  const kind = merged.book.title && !merged.book.kind ? kindFrom(results.flatMap((r) => r.result?.genres ?? [])) : undefined;
  if (kind) merged.book.kind = kind;
  return { ...merged, report };
}

/** Shops and libraries file manga and comics under names of their own. */
function kindFrom(genres: string[]): Kind | undefined {
  const all = genres.map(fold);
  if (all.some((g) => /\bmang(a|as|alar)\b|\bmanhwa\b|\bmanhua\b/.test(g))) return "manga";
  return all.some((g) => /^comics\b|^comic$|\bcomic (books?|strips?)\b|\bgraphic novels?\b|\bcizgi roman/.test(g)) ? "comic" : undefined;
}

/** For films and albums. When a source only knows the name on the box, the others are asked about that name. */
export async function lookupBarcode(ean: string, opts: LookupOptions, byName = true): Promise<LookupResult> {
  const asked = [...new Set([...ranked(opts, "music"), ...ranked(opts, "movie")])].filter((p) => p.byBarcode);
  const run = (providers: Provider[]) => ask(providers, opts, async (p, key) => (await p.byBarcode?.(ean, key)) ?? null, (b) => !!b?.title);
  let { results, report } = await run(asked.filter((p) => !p.lastResort));
  if (!results.length) {
    const last = await run(asked.filter((p) => p.lastResort));
    results = last.results;
    report = [...report, ...last.report];
  }
  const found = results.flatMap((r) => r.result ?? []);
  const kind = found[0]?.kind;
  let merged = mergeBooks(found.filter((b) => b.kind === kind));
  const { book } = merged;
  if (kind && byName && !book.authors?.length) {
    const match = await bestMatch(book, kind, opts).catch(() => null);
    // How it is packaged comes from the barcode, everything else from the better source.
    if (match) merged = mergeBooks([{ ...match, format: undefined, discs: undefined, edition: undefined }, book]);
  }
  return { book: { ...merged.book, isbn: undefined, barcode: ean }, from: merged.from, report };
}

/** Finds what is named on a box. Rather nothing than the wrong film or album. */
async function bestMatch(book: BookData, kind: Kind, opts: LookupOptions): Promise<BookData | null> {
  const words = (s?: string) => fold(s ?? "").split(" ").filter(Boolean);
  const box = words(book.title);
  const { hits } = await searchText(book.title ?? "", opts, kind);
  const fitting = hits.filter(({ merged: m }) => {
    const title = words(m.title);
    if (!title.length || !title.every((w) => box.includes(w))) return false;
    if (kind === "movie" && m.year && book.year && Math.abs(m.year - book.year) > 1) return false;
    // "Pink Floyd - The Wall" is on the box of "The Wall", but "The Matrix Reloaded" isn't on that of "The Matrix".
    const known = new Set([...title, ...words(m.authors?.join(" ")), "new", "movie", "film"]);
    return box.every((w) => known.has(w));
  });
  const most = Math.max(0, ...fitting.map(({ merged: m }) => words(m.title).length));
  let best = fitting.filter(({ merged: m }) => words(m.title).length === most);
  if (book.year && best.some(({ merged: m }) => m.year === book.year)) best = best.filter(({ merged: m }) => m.year === book.year);
  if (!best.length) return null;
  // Remakes, and albums that several artists have. The box would have to tell which one it is.
  const unclear = best.length > 1 && (kind === "movie" || new Set(best.map(({ merged: m }) => fold(m.authors?.[0] ?? ""))).size > 1);
  return unclear ? null : completeHit(best[0], opts);
}

export const lookupCode = (code: string, opts: LookupOptions): Promise<LookupResult> =>
  toIsbn13(code) ? lookupIsbn(code, opts) : lookupBarcode(code, opts);

export interface SearchHit {
  /** One entry per source, in rank order. */
  books: BookData[];
  merged: BookData;
}

export async function searchText(query: string, opts: LookupOptions, kind: Kind = "book"): Promise<{ hits: SearchHit[]; report: SourceReport[] }> {
  const { results, report } = await ask(
    ranked(opts, kind).filter((p) => p.byText), opts, async (p, key) => ((await p.byText?.(query, key, p.kinds.includes(kind) ? kind : "book")) ?? []).map((b) => (isPrint(kind) && kind !== "book" ? { ...b, kind } : b)), (l) => l.length > 0
  );
  for (const r of results) r.result = dropRepeats(r.result);
  const groups: BookData[][] = [];
  // Take everyone's first result, then everyone's second, so no source fills the list alone.
  const longest = Math.max(0, ...results.map((r) => r.result.length));
  for (let i = 0; i < longest; i++) {
    for (const { result } of results) {
      const book = result[i];
      if (!book?.title) continue;
      const group = groups.find((g) => fits(g, book) && codeOf(book) && g.some((b) => codeOf(b) === codeOf(book))) ?? groups.find((g) => fits(g, book));
      if (group) group.push(book);
      else groups.push([book]);
    }
  }
  const rank = new Map(results.map((r, i) => [r.provider.name, i]));
  const hits = groups.map((g) => {
    const books = [...g].sort((a, b) => (rank.get(a.source) ?? 0) - (rank.get(b.source) ?? 0));
    return { books, merged: mergeBooks(books).book };
  });
  return { hits: relevant(query, hits), report };
}

/** Best matches first. Some sources answer with anything vaguely similar, which is left out if there are real matches. */
function relevant(query: string, hits: SearchHit[]): SearchHit[] {
  const words = fold(query).split(" ").filter(Boolean);
  const scored = hits.map((hit) => {
    const text = ` ${hit.books.map((b) => fold([b.title, b.subtitle, b.originalTitle, ...(b.authors ?? [])].join(" "))).join(" ")}`;
    return { hit, score: words.filter((w) => text.includes(` ${w}`)).length / (words.length || 1) };
  });
  const good = scored.some((s) => s.score > 0.6) ? scored.filter((s) => s.score > 0.6) : scored;
  return good.sort((a, b) => b.score - a.score).map((s) => s.hit);
}

/** Open catalogues often hold several copies of one record. */
function dropRepeats(books: BookData[]): BookData[] {
  const seen = new Set<string>();
  return books.filter((b) => {
    const key = [b.title, b.authors?.[0], b.publisher, b.year, codeOf(b), b.format].map((x) => fold(String(x ?? ""))).join("|");
    return !seen.has(key) && seen.add(key);
  });
}

/** Different codes are different editions, and one source never lists the same book twice. */
function fits(group: BookData[], book: BookData): boolean {
  if (group.some((g) => g.source === book.source)) return false;
  const code = group.map(codeOf).find((c) => c);
  if (code && codeOf(book)) return code === codeOf(book);
  // Everyone in it, or a result without an author would join two authors' books.
  return group.every((g) => sameWork(g, book));
}

/**
 * Fills in a search result: by its code from everyone when there is one, and from each source's own page.
 * `code` is what the user scanned, when no source knew it. The result is saved under that code.
 */
export async function completeHit(hit: SearchHit, opts: LookupOptions, code?: string): Promise<BookData> {
  const shown = codeOf(hit.merged);
  const detailed = await Promise.all(
    hit.books.map(async (b) => {
      const p = PROVIDERS.find((x) => x.name === b.source);
      const more = await p?.details?.(b, p.key ? opts.keyFor(p.id) : "").catch(() => null);
      // A page about another edition than the one that was shown is no use.
      if (!more || (shown && codeOf(more) && codeOf(more) !== shown)) return b;
      return mergeBooks([more, b]).book;
    })
  );
  const which = shown ?? detailed.map(codeOf).find((c) => c);
  let book = mergeBooks(detailed.filter((b) => !codeOf(b) || codeOf(b) === which)).book;
  const { book: more } = book.isbn ? await lookupIsbn(book.isbn, opts) : which ? await lookupBarcode(which, opts, false) : { book };
  if (KIND[more.kind ?? "book"].like === KIND[book.kind ?? "book"].like) {
    // What the user picked keeps its title; the rest follows the ranking.
    const kind = book.kind ?? more.kind;
    book = { ...mergeBooks([more, book]).book, title: book.title ?? more.title, ...(kind ? { kind } : {}) };
  }
  return code ? withCode(book, code) : book;
}

/** Asks the source that something came from about it again. */
export async function byUrl(url: unknown, kind: Kind, opts: LookupOptions): Promise<BookData | null> {
  if (typeof url !== "string") return null;
  for (const p of providersOf(kind)) {
    const book = await p.byUrl?.(url, p.key ? opts.keyFor(p.id) : "");
    if (book?.title) return book;
  }
  return null;
}

const wordsOf = (s: string | undefined): string[] => fold(s ?? "").split(" ").filter(Boolean);

/** Finds a book that a shop only gives the name of. Rather nothing than another book. */
export async function lookupName(own: BookData, opts: LookupOptions): Promise<{ book: BookData | null; failed: boolean }> {
  const core = (own.title ?? "").replace(/\([^()]*\)/g, " ").replace(/\s*[/|,-]?\s*\d+\.?\s*(bask[ıi]|bas[ıi]m)\b.*$/i, "").replace(/\s[-–]\s*\d+\s*kitap\s*$/i, "").replace(/\s+/g, " ").trim() || (own.title ?? "");
  const whole = fold(core);
  // What stands before a subtitle. Volumes only differ after it.
  const main = /\b(cilt|vol|volume|sayi|kitap)\b/.test(whole) ? whole : fold(core.split(/\s[-–/]\s|\s*:\s+/)[0]);
  const titled = (b: BookData) => {
    const [title, all] = [fold(b.title ?? ""), fold(`${b.title ?? ""} ${b.subtitle ?? ""}`)];
    return !!title && (all === whole || title === whole || (title === main && !b.subtitle));
  };
  const makers = (b: BookData) => {
    const [a, c] = [wordsOf(own.publisher), wordsOf(b.publisher)].map((w) => w.filter((x) => !/^(yayin\w*|yay|kitabevi|kitap\w*|basim\w*|a|s|as|ltd|books|press|publishing)$/.test(x)));
    return a.length > 0 && c.length > 0 && (a.every((w) => c.includes(w)) || c.every((w) => a.includes(w)));
  };
  const written = (b: BookData) => {
    if (!own.authors?.length) return makers(b);
    return own.authors.some((x) => b.authors?.some((y) => {
      const [p, q] = [wordsOf(x), wordsOf(y)];
      return p.length > 0 && q.length > 0 && (q.includes(p[p.length - 1]) || p.includes(q[q.length - 1]));
    }));
  };
  // The same printing, so that its ISBN and pages are true for this one as well.
  const printed = (b: BookData) => makers(b) && !!b.year && b.year === own.year;

  const { hits, report } = await searchText([core, own.authors?.[0]].filter(Boolean).join(" "), opts, own.kind);
  const failed = !hits.length && report.some((r) => r.state === "failed");
  // Shops often add to a title or shorten it. That is fine if everything else is the same.
  const longer = (b: BookData) => {
    const title = fold(b.title ?? "");
    return title.includes(" ") && main !== whole.split(" ")[0] && !/\b(cilt|vol|volume|sayi|kitap)\b/.test(`${whole} ${title}`) && (whole.startsWith(`${title} `) || title.startsWith(`${whole} `)) && printed(b);
  };
  const good = hits.filter((h) => written(h.merged) && (titled(h.merged) || longer(h.merged)));
  // Some sources only give the year on the book's own page.
  const hit = good.find((h) => printed(h.merged)) ?? good.find((h) => makers(h.merged) && !h.merged.year) ?? good[0];
  if (!hit) return { book: null, failed };
  const book = await completeHit(hit, opts);
  if (printed(book)) return { book, failed: false };
  const { source, kind, originalTitle, genres, description } = book;
  return { book: { source, kind, originalTitle, genres, description }, failed: false };
}
