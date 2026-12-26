import { Cell, Table, unique, utf8 } from "./table";

// Writes the SQLite file format itself (https://www.sqlite.org/fileformat2.html).
// The real SQLite would make the plugin twice as big, and only these few parts of it are needed.

const PAGE = 4096;
const LEAF = 13;
const INNER = 5;
/** Longer rows keep the rest in pages of their own. */
const MOST = PAGE - 35;
const LEAST = Math.floor(((PAGE - 12) * 32) / 255) - 23;

export function writeSqlite(tables: Table[]): Uint8Array {
  const pages: Uint8Array[] = [new Uint8Array(PAGE)]; // the first one is filled in last
  const schema = tables.map(({ name, columns, rows }): Cell[] => {
    const names = unique(columns, ["id"]);
    const types = columns.map((_, x) => typeOf(rows.map((r) => r[x])));
    const root = tree(pages, rows.map((r) => [null, ...r.map((c, x) => convert(c, types[x]))]), types);
    const sql = `CREATE TABLE ${quote(name)} (\n  "id" INTEGER PRIMARY KEY${names.map((n, x) => `,\n  ${quote(n)} ${types[x]}`).join("")}\n)`;
    return ["table", name, name, root, sql];
  });
  tree(pages, schema, [], true);

  const head = new DataView(pages[0].buffer);
  pages[0].set(utf8("SQLite format 3\0"));
  head.setUint16(16, PAGE);
  pages[0].set([1, 1, 0, 64, 32, 32], 18);
  for (const [at, value] of [[24, 1], [28, pages.length], [40, 1], [44, 4], [56, 1], [92, 1], [96, 3_045_000]]) head.setUint32(at, value);
  const file = new Uint8Array(pages.length * PAGE);
  pages.forEach((p, i) => file.set(p, i * PAGE));
  return file;
}

type Type = "INTEGER" | "REAL" | "TEXT" | "BLOB";

function typeOf(cells: Cell[]): Type {
  const all = cells.filter((c) => c !== null);
  if (all.length && all.every((c) => c instanceof Uint8Array)) return "BLOB";
  if (all.length && all.every((c) => typeof c === "boolean" || Number.isSafeInteger(c))) return "INTEGER";
  return all.length && all.every((c) => typeof c === "number") ? "REAL" : "TEXT";
}

function convert(cell: Cell, type: Type): Cell {
  if (cell === null || cell instanceof Uint8Array) return cell;
  return type === "TEXT" ? String(cell) : Number(cell);
}

const quote = (name: string): string => `"${name.replace(/\0/g, "").replace(/"/g, '""')}"`;

/** Puts rows into pages, with pages above them that say where to find which row. Returns the number of the top one. */
function tree(pages: Uint8Array[], rows: Cell[][], types: Type[], first = false): number {
  const cells = rows.map((row, i) => {
    const data = record(row, types);
    return { key: i + 1, bytes: join([varint(data.length), varint(i + 1), spill(pages, data)]) };
  });
  // The first page of the file starts with a header, so less fits there.
  const start = first ? 100 : 0;
  const add = (type: number, list: Uint8Array[], right = 0): number => {
    pages.push(page(type, list, right, 0));
    return pages.length;
  };
  const size = (list: { bytes: Uint8Array }[]) => list.reduce((n, c) => n + c.bytes.length + 2, 0);
  if (size(cells) <= PAGE - start - 8) {
    const list = cells.map((c) => c.bytes);
    if (!first) return add(LEAF, list);
    pages[0] = page(LEAF, list, 0, start);
    return 1;
  }
  let level = fill(cells, (c) => c.bytes.length + 2, PAGE - 8).map((group) => ({ key: group[group.length - 1].key, page: add(LEAF, group.map((c) => c.bytes)) }));
  for (;;) {
    // Each page above holds the last row number of all its parts but one, which is at the right.
    const inner = (group: typeof level) => group.slice(0, -1).map((c) => join([uint32(c.page), varint(c.key)]));
    const right = (group: typeof level) => group[group.length - 1].page;
    if (level.length * 11 <= PAGE - start - 12) {
      if (!first) return add(INNER, inner(level), right(level));
      pages[0] = page(INNER, inner(level), right(level), start);
      return 1;
    }
    const groups = fill(level, () => 11, PAGE - 12);
    const last = groups[groups.length - 1];
    if (last.length === 1) last.unshift(groups[groups.length - 2].pop() as (typeof level)[number]);
    level = groups.map((g) => ({ key: g[g.length - 1].key, page: add(INNER, inner(g), right(g)) }));
  }
}

function fill<T>(items: T[], size: (item: T) => number, room: number): T[][] {
  const groups: T[][] = [[]];
  let used = 0;
  for (const item of items) {
    if (used + size(item) > room) {
      groups.push([]);
      used = 0;
    }
    groups[groups.length - 1].push(item);
    used += size(item);
  }
  return groups;
}

function page(type: number, cells: Uint8Array[], right: number, start: number): Uint8Array {
  const bytes = new Uint8Array(PAGE);
  const view = new DataView(bytes.buffer);
  const head = type === INNER ? 12 : 8;
  let end = PAGE;
  cells.forEach((c, i) => {
    end -= c.length;
    bytes.set(c, end);
    view.setUint16(start + head + i * 2, end);
  });
  bytes[start] = type;
  view.setUint16(start + 3, cells.length);
  view.setUint16(start + 5, end);
  if (type === INNER) view.setUint32(start + 8, right);
  return bytes;
}

/** The part of a row that stays in its page, followed by where the rest is. */
function spill(pages: Uint8Array[], data: Uint8Array): Uint8Array {
  if (data.length <= MOST) return data;
  const part = LEAST + ((data.length - LEAST) % (PAGE - 4));
  const here = part <= MOST ? part : LEAST;
  const next = pages.length + 1;
  for (let at = here; at < data.length; at += PAGE - 4) {
    const bytes = new Uint8Array(PAGE);
    const more = at + PAGE - 4 < data.length;
    bytes.set(uint32(more ? pages.length + 2 : 0));
    bytes.set(data.subarray(at, at + PAGE - 4), 4);
    pages.push(bytes);
  }
  return join([data.subarray(0, here), uint32(next)]);
}

/** One row: first what type and length each value has, then the values. */
function record(cells: Cell[], types: Type[]): Uint8Array {
  const values = cells.map((c, i): [number, Uint8Array] => {
    if (c === null) return [0, new Uint8Array()];
    if (c instanceof Uint8Array) return [12 + c.length * 2, c];
    if (typeof c === "string") {
      const bytes = utf8(c.replace(/\0/g, ""));
      return [13 + bytes.length * 2, bytes];
    }
    const view = new DataView(new ArrayBuffer(8));
    const n = Number(c);
    if (types[i - 1] === "REAL") {
      view.setFloat64(0, n);
      return [7, new Uint8Array(view.buffer)];
    }
    view.setBigInt64(0, BigInt(n));
    return [6, new Uint8Array(view.buffer)];
  });
  const kinds = join(values.map(([kind]) => varint(kind)));
  // The length counts itself too.
  let length = kinds.length + 1;
  if (varint(length).length > 1) length = kinds.length + varint(kinds.length + 2).length;
  return join([varint(length), kinds, ...values.map(([, bytes]) => bytes)]);
}

/** Seven bits at a time, with a mark on all but the last. */
function varint(n: number): Uint8Array {
  const out = [n % 128];
  for (let rest = Math.floor(n / 128); rest > 0; rest = Math.floor(rest / 128)) out.unshift((rest % 128) | 128);
  return Uint8Array.from(out);
}

const uint32 = (n: number): Uint8Array => Uint8Array.from([n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);

function join(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}
