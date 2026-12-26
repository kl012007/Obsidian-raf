/** The part of syncing that has no Obsidian in it: hashing, planning and merging. */

export type Props = Record<string, unknown>;

/** A book as it travels between devices. */
export interface BookRecord {
  id: string;
  /** File name without folder or extension. */
  name: string;
  props: Props;
  body: string;
  mtime: number;
}

/** Hash of the properties and hash of the text. */
export type Stamp = [props: string, body: string];
export type Index = Record<string, Stamp>;
/** Book id to the time it was deleted. */
export type Tombstones = Record<string, number>;

export const same = (a?: Stamp, b?: Stamp): boolean => !!a && !!b && a[0] === b[0] && a[1] === b[1];

/** cyrb53: short and fast. Only used to notice changes, not for security. */
export function hash(s: string): string {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
}

/** The same value always gives the same text, whatever order its keys are in. Empty properties don't count. */
export function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") {
    const o = v as Props;
    return `{${Object.keys(o).filter((k) => !blank(o[k])).sort().map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(",")}}`;
  }
  return JSON.stringify(v ?? null);
}

const blank = (v: unknown) => v === undefined || v === null || v === "" || (Array.isArray(v) && !v.length);
export const tidyBody = (s: string): string => s.replace(/\r\n?/g, "\n").trim();
export const stampOf = (r: Pick<BookRecord, "props" | "body">): Stamp => [hash(canonical(r.props)), hash(tidyBody(r.body))];

export interface Plan {
  /** Books to ask the other device for. */
  want: string[];
  /** Books to move to the trash here. */
  remove: string[];
  /** Books that are the same on both sides. */
  equal: string[];
}

/**
 * Compares both sides with what they looked like when they last agreed.
 * Each device makes its own plan, so a book changed only here is left to the other device to ask for.
 */
export function plan(mine: Index, theirs: Index, base: Index, myDead: Tombstones, theirDead: Tombstones, deletions: boolean): Plan {
  const out: Plan = { want: [], remove: [], equal: [] };
  for (const [id, their] of Object.entries(theirs)) {
    const my = mine[id];
    if (!my) {
      // Deleted here: only bring it back if it was changed over there since.
      if (!(id in myDead) || (base[id] && !same(their, base[id]))) out.want.push(id);
    } else if (same(my, their)) out.equal.push(id);
    else if (!same(their, base[id])) out.want.push(id);
  }
  if (deletions) {
    for (const id of Object.keys(theirDead)) {
      // Only if it hasn't changed here since both sides agreed on it.
      if (!(id in theirs) && mine[id] && same(mine[id], base[id])) out.remove.push(id);
    }
  }
  return out;
}

export const OTHER_VERSION = "## Other version";

/**
 * Combines two versions. `base` is what both had when they last agreed, if known.
 * Gives the same result on both devices, and never drops text: if both sides
 * rewrote the note, the older text is kept under its own heading.
 */
export function merge(a: BookRecord, b: BookRecord, base?: Stamp): BookRecord {
  const [sa, sb] = [stampOf(a), stampOf(b)];
  const newerFirst = a.mtime !== b.mtime ? a.mtime > b.mtime : canonical([a.props, a.body]) > canonical([b.props, b.body]);
  const [hi, lo] = newerFirst ? [a, b] : [b, a];
  return {
    id: hi.id,
    name: hi.name,
    mtime: hi.mtime,
    props: pick(sa[0], sb[0], base?.[0], a.props, b.props) ?? { ...withoutBlanks(lo.props), ...withoutBlanks(hi.props) },
    body: pick(sa[1], sb[1], base?.[1], a.body, b.body) ?? joinBodies(hi.body, lo.body),
  };
}

/** If only one side changed, that side is right. Undefined means both did. */
function pick<T>(ha: string, hb: string, base: string | undefined, a: T, b: T): T | undefined {
  if (ha === hb || hb === base) return a;
  if (ha === base) return b;
  return undefined;
}

const withoutBlanks = (p: Props): Props => Object.fromEntries(Object.entries(p).filter(([, v]) => !blank(v)));

function joinBodies(hi: string, lo: string): string {
  const [h, l] = [tidyBody(hi), tidyBody(lo)];
  if (h.includes(l)) return hi;
  if (l.includes(h)) return lo;
  return `${h}\n\n${OTHER_VERSION}\n\n${l}\n`;
}

/** LAN Link carries at most 60 KB per message, so longer ones are cut into parts. */
const PART = 14_000;
export const MAX_PARTS = 400;

export type Part = { t: "part"; k: string; i: number; n: number; d: string };

export function toParts(msg: { t: string }, key: string): ({ t: string } | Part)[] {
  const text = JSON.stringify(msg);
  if (text.length <= PART) return [msg];
  const n = Math.ceil(text.length / PART);
  if (n > MAX_PARTS) throw new Error("This book's note is too long to sync");
  return Array.from({ length: n }, (_, i) => ({ t: "part", k: key, i, n, d: text.slice(i * PART, (i + 1) * PART) }));
}

/** Puts parts back together. Only a few messages can be incomplete at once, so a broken peer can't fill the memory. */
export class Joiner {
  private open = new Map<string, string[]>();

  add(p: Record<string, unknown>): unknown {
    const { k, i, n, d } = p as Partial<Part>;
    if (typeof k !== "string" || typeof d !== "string" || !Number.isInteger(i) || !Number.isInteger(n)) return null;
    if (n! < 1 || n! > MAX_PARTS || i! < 0 || i! >= n!) return null;
    const parts = this.open.get(k) ?? [];
    this.open.set(k, parts);
    if (this.open.size > 8) this.open.delete(this.open.keys().next().value as string);
    parts[i!] = d;
    if (Object.keys(parts).length < n!) return null;
    this.open.delete(k);
    try {
      return JSON.parse(parts.join(""));
    } catch {
      return null;
    }
  }

  clear(): void {
    this.open.clear();
  }
}

/** Checks a book that came from the other device. Returns null if anything is off. */
export function parseRecord(x: unknown): BookRecord | null {
  if (!x || typeof x !== "object") return null;
  const { id, name, props, body, mtime } = x as Partial<BookRecord>;
  if (typeof id !== "string" || !id || id.length > 300) return null;
  if (typeof name !== "string" || typeof body !== "string" || typeof mtime !== "number" || !Number.isFinite(mtime)) return null;
  if (!props || typeof props !== "object" || Array.isArray(props)) return null;
  const clean: Props = {};
  for (const [k, v] of Object.entries(props)) if (k !== "__proto__" && !blank(v)) clean[k] = v;
  return { id, name: safeName(name), props: clean, body, mtime };
}

/** A file name that works on every system, with no folders and no hidden files. */
export function safeName(s: string): string {
  const name = s
    .replace(/[\x00-\x1f\\/:*?"<>|#^[\]]/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[.\s]+|[.\s]+$/g, "")
    .slice(0, 120)
    .trim();
  return name || "Untitled book";
}
