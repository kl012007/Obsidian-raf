/** What a cell of a spreadsheet or database can hold. */
export type Cell = string | number | boolean | null | Uint8Array;

export interface Table {
  name: string;
  columns: string[];
  rows: Cell[][];
}

/** Makes names different where they only differ in case, as databases don't tell those apart. */
export function unique(names: string[], taken: string[] = []): string[] {
  const used = new Set(taken.map((n) => n.toLowerCase()));
  return names.map((name) => {
    let free = name;
    for (let n = 2; used.has(free.toLowerCase()); n++) free = `${name} ${n}`;
    used.add(free.toLowerCase());
    return free;
  });
}

export const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);
