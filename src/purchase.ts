import { fold } from "./book";
import { copiesOf } from "./kinds";
import type { Props } from "./sync-core";

/** What was paid for one copy, and what sets it apart from the others. The first copy has `price`, the second `price 2`, so that every table can show them. */
export interface Purchase {
  price?: number;
  currency?: string;
  /** YYYY-MM-DD */
  bought?: string;
  /** Link to a photo of the bill. */
  bill?: string;
  /** Tags such as "Signed" or "Paperback". */
  difference?: string[];
}

const FIELDS = ["price", "currency", "bought", "bill", "difference"] as const;
type Field = (typeof FIELDS)[number];
const KEY = /^(price|currency|bought|bill|difference)(?: ([2-9]|[1-9]\d{1,2}))?$/;

export const keyFor = (field: Field, copy: number): string => (copy > 1 ? `${field} ${copy}` : field);
export function parseKey(key: string): { field: Field; copy: number } | null {
  const m = key.match(KEY);
  return m ? { field: m[1] as Field, copy: Number(m[2] ?? 1) } : null;
}

const first = (v: unknown): unknown => (Array.isArray(v) ? v[0] : v);

export function readPurchase(props: Props, copy: number): Purchase {
  const get = (f: Field) => first(props[keyFor(f, copy)]);
  const money = parseMoney(get("price"));
  const currency = codeOfCurrency(get("currency")) ?? money?.currency;
  const bought = String(get("bought") ?? "").match(/^\d{4}-\d\d-\d\d/)?.[0];
  const bill = get("bill");
  const difference = readTags(props[keyFor("difference", copy)]);
  return {
    ...(money ? { price: money.price, ...(currency ? { currency } : {}) } : {}),
    ...(bought ? { bought } : {}),
    ...(typeof bill === "string" && bill ? { bill } : {}),
    ...(difference.length ? { difference } : {}),
  };
}

/** From a list, or from text with commas. Each one once. */
export const readTags = (v: unknown): string[] =>
  [v].flat().filter((x) => typeof x === "string" || typeof x === "number").flatMap((x) => String(x).split(",")).map((t) => t.trim())
    .filter((t, i, all) => t && all.findIndex((o) => fold(o) === fold(t)) === i);

export const isBlank = (p: Purchase): boolean => p.price === undefined && !p.bought && !p.bill && !p.difference?.length;

/** How many copies there are, or that something is known about. */
export const slotsOf = (props: Props): number => Math.max(copiesOf(props), ...Object.keys(props).map((k) => parseKey(k)?.copy ?? 1));

/** Replaces what is known about all copies, and how many there are. */
export function writePurchases(props: Props, all: Purchase[]): void {
  for (const k of Object.keys(props)) if (parseKey(k)) delete props[k];
  all.forEach((p, i) => {
    for (const f of FIELDS) if (p[f] !== undefined && p[f] !== "" && (f !== "difference" || p.difference?.length) && (f !== "currency" || p.price !== undefined)) props[keyFor(f, i + 1)] = p[f];
  });
  if (all.length > 1) props.copies = all.length;
  else delete props.copies;
}

/** Takes one copy out. Those after it move up, with everything that is written about them. */
export function removeCopy(props: Props, copy: number): number {
  const n = slotsOf(props);
  if (n < 2) return n;
  for (let i = copy; i <= n; i++) {
    for (const f of FIELDS) {
      const next = props[keyFor(f, i + 1)];
      if (i < n && next !== undefined) props[keyFor(f, i)] = next;
      else delete props[keyFor(f, i)];
    }
  }
  if (n > 2) props.copies = n - 1;
  else delete props.copies;
  return n - 1;
}

/** The ones to choose from. Any other code works too, if it was typed in a note or a file. */
export const CURRENCIES = ["TRY", "EUR", "USD", "GBP", "JPY", "CHF", "CAD", "AUD", "AZN", "RUB", "SEK", "NOK", "DKK", "PLN", "CZK", "HUF", "RON", "BGN", "UAH", "SAR", "AED", "INR", "CNY", "KRW", "BRL", "MXN"];

const SIGNS: [RegExp, string][] = [[/₺|\btl\b/i, "TRY"], [/€/, "EUR"], [/£/, "GBP"], [/¥|円/, "JPY"], [/₽/, "RUB"], [/₩/, "KRW"], [/₹/, "INR"], [/₼/, "AZN"], [/\$/, "USD"]];
export const codeOfCurrency = (v: unknown): string | undefined => {
  const s = String(v ?? "").trim();
  if (/^[a-z]{3}$/i.test(s)) return s.toUpperCase();
  return SIGNS.find(([sign]) => sign.test(s))?.[1];
};

/** Reads "1.250,50 TL", "$12.99" and plain numbers. */
export function parseMoney(v: unknown): { price: number; currency?: string } | null {
  if (typeof v === "number") return Number.isFinite(v) && v >= 0 ? { price: v } : null;
  if (typeof v !== "string") return null;
  const m = v.trim().match(/^([^\d.,-]*?)\s*(\d[\d.,\s\u00a0']*)\s*([^\d.,]*)$/);
  if (!m) return null;
  const currency = codeOfCurrency(m[1]) ?? codeOfCurrency(m[3]);
  if ((m[1] || m[3]) && !currency) return null;
  const digits = m[2].replace(/[\s\u00a0']/g, "").replace(/[.,]$/, "");
  const signs = digits.replace(/\d/g, "");
  const last = signs.at(-1) ?? "";
  // The last sign counts cents, unless it only splits thousands.
  const cents = !!last && !(signs.length > 1 && new Set(signs).size === 1) && (new Set(signs).size > 1 || !/^[1-9]\d{0,2}[.,]\d{3}$/.test(digits));
  const at = cents ? digits.lastIndexOf(last) : digits.length;
  const price = Number(`${digits.slice(0, at).replace(/\D/g, "")}.${digits.slice(at + 1) || 0}`);
  return Number.isFinite(price) ? { price: Math.round(price * 100) / 100, ...(currency ? { currency } : {}) } : null;
}

export function money(price: number, currency: string | undefined, language: string): string {
  try {
    if (currency) return new Intl.NumberFormat(language, { style: "currency", currency, currencyDisplay: "narrowSymbol", minimumFractionDigits: Number.isInteger(price) ? 0 : undefined }).format(price);
  } catch {
    // Not a currency that this device knows.
  }
  return `${price}${currency ? ` ${currency}` : ""}`;
}

/** As it is typed into a field. */
export const typedPrice = (n: number, language: string): string => new Intl.NumberFormat(language, { useGrouping: false, maximumFractionDigits: 2 }).format(n);

export function day(iso: string, language: string): string {
  const d = new Date(`${iso}T12:00:00`);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString(language, { day: "numeric", month: "short", year: "numeric" });
}

/** All that was paid, for each currency. */
export function totals(props: Props): Map<string, number> {
  const out = new Map<string, number>();
  for (let i = 1; i <= slotsOf(props); i++) {
    const { price, currency = "" } = readPurchase(props, i);
    if (price !== undefined) out.set(currency, Math.round(((out.get(currency) ?? 0) + price) * 100) / 100);
  }
  return out;
}
