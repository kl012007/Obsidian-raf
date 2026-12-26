import { BookData, fold, isTurkishIsbn, mergeBooks, MergedBook, sameWork } from "./book";
import { Provider, PROVIDERS } from "./providers";

export interface SourceSetting {
  id: string;
  on: boolean;
}

export interface LookupOptions {
  /** In rank order: earlier sources win when several know the same field. */
  sources: SourceSetting[];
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
export function normalizeSources(saved: unknown): SourceSetting[] {
  const out: SourceSetting[] = [];
  for (const s of Array.isArray(saved) ? (saved as Partial<SourceSetting>[]) : []) {
    if (PROVIDERS.some((p) => p.id === s?.id) && !out.some((o) => o.id === s.id)) out.push({ id: s.id as string, on: s.on !== false });
  }
  for (const p of PROVIDERS) if (!out.some((o) => o.id === p.id)) out.push({ id: p.id, on: true });
  return out;
}

export function ranked(opts: LookupOptions, isbn?: string): Provider[] {
  const list = opts.sources.filter((s) => s.on).flatMap((s) => PROVIDERS.find((p) => p.id === s.id) ?? []);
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

export interface IsbnResult extends MergedBook {
  report: SourceReport[];
}

/** Asks every source at once and combines the answers. `book` has no title if nobody knew the ISBN. */
export async function lookupIsbn(isbn: string, opts: LookupOptions): Promise<IsbnResult> {
  const { results, report } = await ask(ranked(opts, isbn), opts, (p, key) => p.byIsbn(isbn, key), (b) => !!b?.title);
  const merged = mergeBooks(results.flatMap((r) => r.result ?? []));
  merged.book.isbn = isbn;
  return { ...merged, report };
}

export interface SearchHit {
  /** One entry per source, in rank order. */
  books: BookData[];
  merged: BookData;
}

export async function searchText(query: string, opts: LookupOptions): Promise<{ hits: SearchHit[]; report: SourceReport[] }> {
  const { results, report } = await ask(ranked(opts), opts, (p, key) => p.byText(query, key), (l) => l.length > 0);
  for (const r of results) r.result = dropRepeats(r.result);
  const groups: BookData[][] = [];
  // Take everyone's first result, then everyone's second, so no source fills the list alone.
  const longest = Math.max(0, ...results.map((r) => r.result.length));
  for (let i = 0; i < longest; i++) {
    for (const { result } of results) {
      const book = result[i];
      if (!book?.title) continue;
      const group = groups.find((g) => fits(g, book) && book.isbn && g.some((b) => b.isbn === book.isbn)) ?? groups.find((g) => fits(g, book));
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
    const key = [b.title, b.authors?.[0], b.publisher, b.year, b.isbn].map((x) => fold(String(x ?? ""))).join("|");
    return !seen.has(key) && seen.add(key);
  });
}

/** Different ISBNs are different editions, and one source never lists the same book twice. */
function fits(group: BookData[], book: BookData): boolean {
  if (group.some((g) => g.source === book.source)) return false;
  const isbn = group.find((g) => g.isbn)?.isbn;
  if (isbn && book.isbn) return isbn === book.isbn;
  // Everyone in it, or a result without an author would join two authors' books.
  return group.every((g) => sameWork(g, book));
}

/** Fills in a search result: by ISBN from everyone when there is one, and from each source's own page. */
export async function completeHit(hit: SearchHit, opts: LookupOptions): Promise<BookData> {
  const detailed = await Promise.all(
    hit.books.map(async (b) => {
      const p = PROVIDERS.find((x) => x.name === b.source);
      if (!p?.details) return b;
      const more = await p.details(b, p.key ? opts.keyFor(p.id) : "").catch(() => null);
      return more ? mergeBooks([more, b]).book : b;
    })
  );
  // Details can reveal that a source meant another edition. The one that was shown is the one to save.
  const isbn = hit.merged.isbn ?? detailed.find((b) => b.isbn)?.isbn;
  const own = mergeBooks(detailed.filter((b) => !b.isbn || b.isbn === isbn)).book;
  if (!own.isbn) return own;
  const { book } = await lookupIsbn(own.isbn, opts);
  // What the user picked keeps its title; the rest follows the ranking.
  const all = mergeBooks([book, own]).book;
  return { ...all, title: own.title ?? all.title };
}
