import { setIcon } from "obsidian";
import { fold } from "./book";
import type { Entry } from "./export";
import { isPrint, Kind } from "./kinds";
import { readPurchase, slotsOf } from "./purchase";
import type { Props } from "./sync-core";
import { t } from "./words";

const MOST = 10;
const usual = (kind: Kind): string[] =>
  isPrint(kind) ? [t("Signed"), t("First edition"), t("Hardcover"), t("Paperback"), t("Gift"), t("Damaged")] : [t("Signed"), t("Limited edition"), t("Sealed"), t("Gift"), t("Damaged")];

/** What the user has called copies before, the most common first, and then what is usual for such a thing. */
export function suggestTags(entries: Entry[], kind: Kind): string[] {
  const found = new Map<string, { tag: string; n: number }>();
  for (const { props } of entries) {
    for (let i = 1; i <= slotsOf(props); i++) {
      for (const tag of readPurchase(props, i).difference ?? []) {
        const at = found.get(fold(tag));
        if (at) at.n++;
        else found.set(fold(tag), { tag, n: 1 });
      }
    }
  }
  const own = [...found.values()].sort((a, b) => b.n - a.n).map((x) => x.tag);
  return [...own, ...usual(kind).filter((t) => !found.has(fold(t)))].slice(0, MOST);
}

/** Tags to tap, and a field for one's own. The list always holds what was chosen. */
export function tagPicker(el: HTMLElement, chosen: string[], suggested: string[], label: string): { finish(): void } {
  const box = el.createDiv("raf-copy-tags");
  const chips = box.createDiv("raf-copy-chips");
  const shown = [...chosen];
  for (const t of suggested) if (!shown.some((s) => fold(s) === fold(t))) shown.push(t);
  const at = (tag: string) => chosen.findIndex((c) => fold(c) === fold(tag));
  const draw = () => {
    chips.empty();
    for (const tag of shown) {
      const b = chips.createEl("button", { text: tag, type: "button", attr: { "aria-pressed": String(at(tag) >= 0) } });
      b.addEventListener("click", () => {
        if (at(tag) >= 0) chosen.splice(at(tag), 1);
        else chosen.push(tag);
        b.setAttribute("aria-pressed", String(at(tag) >= 0));
      });
    }
  };
  const row = box.createDiv("raf-copy-own");
  const input = row.createEl("input", { type: "text", placeholder: t("Another tag"), attr: { "aria-label": label, enterkeyhint: "done" } });
  const finish = () => {
    const more = input.value.split(",").map((t) => t.trim()).filter(Boolean);
    input.value = "";
    for (const tag of more) {
      const known = shown.find((s) => fold(s) === fold(tag)) ?? tag;
      if (known === tag && !shown.includes(tag)) shown.push(tag);
      if (at(known) < 0) chosen.push(known);
    }
    if (more.length) draw();
  };
  const add = row.createEl("button", { cls: "clickable-icon", type: "button", attr: { "aria-label": t("Add this tag") } });
  setIcon(add, "plus");
  add.addEventListener("click", finish);
  input.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || e.isComposing) return;
    e.preventDefault();
    finish();
  });
  draw();
  return { finish };
}

/** "Copy 2: Signed, Gift", for each copy that has tags. */
export const differences = (props: Props): string[] => {
  const n = slotsOf(props);
  return Array.from({ length: n }, (_, i) => readPurchase(props, i + 1).difference?.join(", ") ?? "").flatMap((tags, i) => (tags ? [n > 1 ? t`Copy ${i + 1}: ${tags}` : tags] : []));
};
