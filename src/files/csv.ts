import type { Cell, Table } from "./table";

export type Separator = "," | ";" | "\t";

/** Excel goes by the computer's language: where 1.5 is written 1,5 it expects semicolons. */
export const localSeparator = (): Separator => ((1.5).toLocaleString().includes(",") ? ";" : ",");

export function writeCsv({ columns, rows }: Table, separator: Separator = ","): string {
  const line = (cells: Cell[]) => cells.map((c) => quote(c, separator)).join(separator);
  return [columns, ...rows].map(line).join("\r\n") + "\r\n";
}

function quote(cell: Cell, separator: Separator): string {
  if (cell === null || cell instanceof Uint8Array) return "";
  let text = String(cell);
  // Names come from public databases, and a spreadsheet would run one that is written like a formula.
  if (typeof cell === "string" && /^[=+\-@].*[(|!]/s.test(text)) text = `'${text}`;
  return text.includes(separator) || /["\r\n]|^\s|\s$/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}
