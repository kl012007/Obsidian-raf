import { fold } from "./book";
import { type Kind, toKind } from "./kinds";
import { canLabel } from "./labels";
import { codeOfCurrency } from "./purchase";
import { t } from "./words";

/** How to read the files of one shop or app, chosen by its code. Only data, as templates can come from anyone. */
export interface ImportTemplate {
  /** What is typed to use it. */
  code: string;
  name: string;
  /** Of all prices in the file. */
  currency?: string;
  /** What stands between two names, besides a comma. */
  people?: string;
  /** A column in the file, folded, and what it becomes: a field, or "keep:" and the name of a property. */
  columns: Record<string, string>;
  /** What the file calls each type, folded. */
  types: Record<string, { kind: Kind; format?: string; lookUp?: boolean }>;
}

/** What only templates can use, besides the fields that every file has. */
export const ONLY_TEMPLATES: Record<string, string> = { listing: "ID of the listing", available: "Available", unavailable: "Unavailable since", asOf: "Date of the list" };

const isObject = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);

/** The code as it is compared: "Nadir " is "nadir". */
export const codeFor = (typed: string): string => fold(typed).replace(/ /g, "-");

/** Reads a template from JSON, or from a note with JSON in it. Throws with what is wrong. `fields` are the ones that every file has. */
export function readTemplate(text: string, fields: string[]): ImportTemplate {
  const inside = text.match(/^```(?:json)?[ \t]*\r?\n([\s\S]*?)^```/m)?.[1] ?? text;
  let x: unknown;
  try {
    x = JSON.parse(inside.replace(/^\ufeff/, ""));
  } catch {
    throw new Error(t("This isn't a template: there is no JSON in it, or it has a mistake."));
  }
  if (!isObject(x) || !isObject(x.columns)) throw new Error(t("This isn't a template: it has no “columns”."));
  const code = typeof x.code === "string" ? codeFor(x.code).slice(0, 40) : "";
  if (!code) throw new Error(t("This template has no “code”."));
  const all = [...fields, ...Object.keys(ONLY_TEMPLATES)];
  const columns: Record<string, string> = Object.create(null);
  for (const [name, field] of Object.entries(x.columns)) {
    if (field === "" || field === null) continue;
    const ok = typeof field === "string" && (all.includes(field) || (field.startsWith("keep:") && canLabel(field.slice(5))));
    if (!ok) throw new Error(t`The template has a column “${name}” that becomes “${String(field)}”, which Raf doesn't know.`);
    columns[fold(name)] = field as string;
  }
  const becomes = Object.values(columns);
  if (!becomes.includes("title") && !becomes.includes("code")) throw new Error(t("The template doesn't say which column has the title."));
  const types: ImportTemplate["types"] = Object.create(null);
  for (const [name, v] of Object.entries(isObject(x.types) ? x.types : {})) {
    const it: Record<string, unknown> = isObject(v) ? v : { kind: v };
    const kind = toKind(it.kind);
    if (!kind) throw new Error(t`The template has a type “${name}” that Raf doesn't know.`);
    types[fold(name)] = { kind, ...(typeof it.format === "string" && it.format ? { format: it.format.slice(0, 60) } : {}), ...(it.lookUp === false ? { lookUp: false } : {}) };
  }
  const currency = codeOfCurrency(x.currency);
  return {
    code, name: typeof x.name === "string" && x.name.trim() ? x.name.trim().slice(0, 80) : code, columns, types,
    ...(currency ? { currency } : {}), ...(typeof x.people === "string" && x.people ? { people: x.people.slice(0, 10) } : {}),
  };
}

/** Comes with Raf. The same as docs/import-templates/nadir.json. */
export const NADIR = {
  code: "nadir",
  name: "Nadir Kitap",
  currency: "TRY",
  people: " - ",
  columns: {
    id: "listing", type: "type", title: "title", author: "creator", publisher: "maker", year: "year", condition: "keep:condition", note: "notes",
    price_tl: "sellPrice", other_prices: "keep:other prices", stock: "stock", shipping: "keep:shipping", available: "available", unavailable_since: "unavailable",
    first_seen: "added", last_seen: "asOf", url: "url", image: "cover",
  },
  types: { kitap: { kind: "book" }, dergi: { kind: "book", format: "Magazine", lookUp: false } },
};
export const BUILT_IN = [NADIR];
