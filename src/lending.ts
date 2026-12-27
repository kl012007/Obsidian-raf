import { fold } from "./book";
import type { Entry } from "./export";
import { day } from "./purchase";
import type { Props } from "./sync-core";
import { today } from "./template";
import { locale, t } from "./words";

/** Who has it at the moment. In the note these are `lentTo`, `lentOn` and `dueBack`. */
export interface Loan {
  to: string;
  /** YYYY-MM-DD */
  on?: string;
  due?: string;
}
export const LENDING = ["lentTo", "lentOn", "dueBack"];

const date = (v: unknown): string | undefined => String(v ?? "").match(/^\d{4}-\d\d-\d\d/)?.[0];

/** Null if it is at home. */
export function readLoan(p: Props): Loan | null {
  const to = [p.lentTo].flat().filter((x) => typeof x === "string" || typeof x === "number").map((x) => String(x).replace(/^\[\[([^\]|]*)(?:\|([^\]]*))?\]\]$/, (_, path: string, name?: string) => name ?? path).trim()).filter(Boolean).join(", ");
  if (!to) return null;
  const [on, due] = [date(p.lentOn), date(p.dueBack)];
  return { to, ...(on ? { on } : {}), ...(due ? { due } : {}) };
}

export function writeLoan(p: Props, loan: Loan | null): void {
  // A name that stood there as a link stays one.
  if (!loan || readLoan(p)?.to !== loan.to) p.lentTo = loan?.to;
  [p.lentOn, p.dueBack] = [loan?.on, loan?.due];
  for (const k of LENDING) if (!p[k]) delete p[k];
}

export const isLate = (loan: Loan, now = today()): boolean => !!loan.due && loan.due < now;

/** "Lent to Ayşe since 3 May 2026 · back by 1 Jun 2026" */
export const loanText = ({ to, on, due }: Loan): string =>
  [on ? t`Lent to ${to} since ${day(on, locale())}` : t`Lent to ${to}`, due ? t`back by ${day(due, locale())}` : ""].filter(Boolean).join(" · ");

/** Everyone who has something now, to not type a name twice. */
export function borrowers(entries: Entry[]): string[] {
  const all = new Map<string, string>();
  for (const { props } of entries) {
    const loan = readLoan(props);
    if (loan && !all.has(fold(loan.to))) all.set(fold(loan.to), loan.to);
  }
  return [...all.values()].sort((a, b) => a.localeCompare(b));
}

/** Library.base with a table of what is lent out. It is only added once something is, and isn't put back if someone removes it. */
export function withLoans(base: string): string {
  if (base.includes("lentTo") || !/^views:/m.test(base)) return base;
  const names = [["lentTo", t("Lent to")], ["lentOn", t("Lent on")], ["dueBack", t("Due back")]].map(([id, name]) => `  note.${id}:\n    displayName: ${name}\n`).join("");
  const named = base.replace(/^(properties:\r?\n(?:[ \t].*\r?\n)*)(?=views:)/m, (_, all: string) => all + names);
  return `${named.trimEnd()}\n  - type: table
    name: ${t("Lent out")}
    filters:
      and:
        - "!note.lentTo.isEmpty()"
    order:
      - file.name
      - note.lentTo
      - note.lentOn
      - note.dueBack
    sort:
      - property: note.lentOn
        direction: ASC
`;
}
