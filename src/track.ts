import { KIND, toKind } from "./kinds";
import type { Props } from "./sync-core";
import { t } from "./words";

/** What someone counts while they read or watch. `total` is 0 if nobody knows, as for a series that isn't finished. */
export interface Reach {
  word: "page" | "episode" | "volume" | "issue" | "chapter";
  total: number;
}

const count = (v: unknown): number => {
  const n = Math.floor(Number(v));
  return n > 0 && n < 100_000 ? n : 0;
};

export function reachOf(p: Props): Reach | null {
  const kind = toKind(p.type) ?? "book";
  if (kind === "movie" || kind === "music") return null;
  if (KIND[kind].like === "movie") return { word: "episode", total: count(p.episodes) };
  if (p.progressIn === "chapters") return { word: "chapter", total: count(p.chapters) };
  const parts = partsOf(p);
  // One volume of a series is read by the page.
  if (kind === "book" || !parts) return { word: "page", total: count(p.pages) };
  return { word: parts.word as "volume" | "issue", total: parts.total };
}

/** What a whole series is made of. Null for a single book, or one volume. */
export function partsOf(p: Props): { word: "volume" | "issue" | "season"; total: number } | null {
  const kind = toKind(p.type) ?? "book";
  if (kind === "series") return { word: "season", total: count(p.seasons) };
  if (KIND[kind].like !== "book" || p.volume) return null;
  const [issues, volumes] = [count(p.issues), count(p.volumes)];
  const one = !!(p.pages || p.isbn);
  if (kind === "comic" && (issues || (!volumes && !one))) return { word: "issue", total: issues };
  if (volumes || p.owned || (kind !== "book" && !one)) return { word: "volume", total: volumes };
  return null;
}

/** "Season 3, episode 4" for the 24th episode, if the length of the seasons is known. */
export function seasonAt(lengths: unknown, episode: number): string {
  const list = (Array.isArray(lengths) ? lengths : String(lengths ?? "").split(",")).map(count);
  let left = episode;
  for (const [i, n] of list.entries()) {
    if (!n) return "";
    if (left > 0 && left <= n) return t`Season ${i + 1}, episode ${left}`;
    left -= n;
  }
  return "";
}

export const MOST_PARTS = 2000;

/** "1-12, 15" as numbers. */
export function parseRanges(v: unknown): Set<number> {
  const out = new Set<number>();
  for (const part of [v].flat().map((x) => String(x ?? "")).join(",").replace(/\s*[-–]\s*/g, "-").split(/[,;\s]+/)) {
    const m = part.match(/^(\d{1,5})(?:-(\d{1,5}))?$/);
    if (!m) continue;
    const [from, to] = [Number(m[1]), Number(m[2] ?? m[1])];
    for (let n = from; n <= Math.min(to, MOST_PARTS); n++) if (n > 0) out.add(n);
  }
  return out;
}

export function toRanges(all: Set<number>): string {
  const out: [number, number][] = [];
  for (const n of [...all].sort((a, b) => a - b)) {
    const last = out.at(-1);
    if (last && last[1] === n - 1) last[1] = n;
    else out.push([n, n]);
  }
  return out.map(([a, b]) => (a === b ? `${a}` : `${a}-${b}`)).join(", ");
}
