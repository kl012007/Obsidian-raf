import { Modal, Notice, Platform, setIcon, Setting, TFile } from "obsidian";
import { suggestTags, tagPicker } from "./copy-tags";
import { shrink } from "./decode";
import { toKind } from "./kinds";
import type RafPlugin from "./main";
import { codeOfCurrency, CURRENCIES, day, isBlank, keyFor, money, parseMoney, Purchase, readPurchase, slotsOf, totals, typedPrice } from "./purchase";
import type { Props } from "./sync-core";
import { locale, t } from "./words";

/** What the form holds for one copy until it is saved. */
export interface CopyDraft extends Purchase {
  /** As it was typed. */
  text: string;
  photo?: ArrayBuffer;
  shown: string | null;
}

/** The tags, price, date and bill of each copy. */
export class PurchaseModal extends Modal {
  private drafts: CopyDraft[];
  private title: string;
  private suggested: string[];
  /** The library's own, or the one that was used last. */
  private usual: string;
  /** Takes over tags that were typed, but not added yet. */
  private pickers: { finish(): void }[] = [];

  constructor(private plugin: RafPlugin, private file: TFile) {
    super(plugin.app);
    const library = plugin.libraryOf(file);
    const props = library.props(file) ?? {};
    this.title = library.title(file);
    this.usual = library.currency ?? plugin.settings.currency;
    this.suggested = suggestTags(library.entries(), toKind(props.type) ?? "book");
    this.drafts = Array.from({ length: slotsOf(props) }, (_, i): CopyDraft => {
      const p = readPurchase(props, i + 1);
      const raw = props[keyFor("price", i + 1)];
      return { ...p, text: p.price !== undefined ? this.typed(p.price) : raw === undefined || raw === null ? "" : String(raw), shown: library.billFile(p.bill, file) ? library.billSrc(p.bill, file) : null };
    });
  }

  private typed = (n: number): string => typedPrice(n, locale());

  onOpen(): void {
    this.modalEl.addClass("raf-purchase");
    this.setTitle(this.title);
    this.draw();
  }

  onClose(): void {
    this.drafts.forEach((d) => this.release(d));
    this.contentEl.empty();
  }

  private release(d: CopyDraft): void {
    if (d.shown?.startsWith("blob:")) URL.revokeObjectURL(d.shown);
  }

  private draw(): void {
    const { contentEl: el, drafts } = this;
    this.pickers.forEach((p) => p.finish());
    this.pickers = [];
    el.empty();
    drafts.forEach((d, i) => this.copy(el, d, i));
    const foot = el.createDiv("raf-purchase-foot");
    const add = foot.createEl("button", { type: "button" });
    setIcon(add.createSpan(), "plus");
    add.createSpan({ text: t("Add another copy") });
    add.addEventListener("click", () => {
      drafts.push({ text: "", shown: null, currency: drafts.at(-1)?.currency });
      this.draw();
    });
    const save = foot.createEl("button", { cls: "mod-cta", text: t("Save"), type: "button" });
    save.addEventListener("click", () => void this.save(save));
  }

  private copy(el: HTMLElement, d: CopyDraft, i: number): void {
    const { drafts } = this;
    const box = el.createDiv("raf-purchase-copy");
    const head = box.createDiv("raf-purchase-head");
    head.createSpan({ text: t`Copy ${i + 1}` });
    if (drafts.length > 1) {
      const x = head.createEl("button", { cls: "clickable-icon", type: "button", attr: { "aria-label": t`Remove copy ${i + 1}` } });
      setIcon(x, "trash-2");
      x.addEventListener("click", () => {
        this.release(d);
        drafts.splice(i, 1);
        this.draw();
      });
    }
    d.difference ??= [];
    const tags = new Setting(box).setName(t("Tags")).setDesc(t("What sets this copy apart."));
    tags.settingEl.addClass("raf-copy-setting");
    this.pickers.push(tagPicker(tags.controlEl, d.difference, this.suggested, t`Tag for copy ${i + 1}`));
    new Setting(box).setName(t("Price")).addText((t) => {
      t.setValue(d.text).onChange((v) => (d.text = v));
      t.inputEl.inputMode = "decimal";
      t.inputEl.addClass("raf-purchase-price");
    }).addDropdown((c) => {
      d.currency ??= this.usual;
      for (const code of new Set([d.currency, this.usual, ...CURRENCIES])) c.addOption(code, code);
      c.setValue(d.currency).onChange((v) => (d.currency = v));
    });
    new Setting(box).setName(t("Date")).addText((t) => {
      t.inputEl.type = "date";
      t.setValue(d.bought ?? "").onChange((v) => (d.bought = v || undefined));
    });

    const bill = new Setting(box).setName(t("Bill"));
    const choose = (label: string, camera: boolean) => {
      const input = bill.controlEl.createEl("input", { type: "file" });
      input.accept = "image/*";
      if (camera) input.setAttribute("capture", "environment");
      input.hide();
      input.addEventListener("change", () => void this.take(d, input.files?.[0]));
      bill.controlEl.createEl("button", { text: label, type: "button" }).addEventListener("click", () => input.click());
    };
    if (d.shown) {
      const img = bill.controlEl.createEl("img", { cls: "raf-purchase-bill", attr: { alt: t`Bill of copy ${i + 1}` } });
      img.src = d.shown;
    } else if (d.bill) bill.setDesc(t("The photo isn't on this device yet."));
    choose(d.shown || d.bill ? t("Change") : t("Choose a photo"), false);
    if (Platform.isMobile) choose(t("Take a photo"), true);
    if (d.shown || d.bill) {
      bill.addExtraButton((b) => b.setIcon("x").setTooltip(t("Remove the photo")).onClick(() => {
        this.release(d);
        Object.assign(d, { shown: null, bill: undefined, photo: undefined });
        this.draw();
      }));
    }
  }

  private async take(d: CopyDraft, file?: File): Promise<void> {
    if (!file) return;
    try {
      // Large enough to read the small print.
      const small = await shrink(file, 2000);
      this.release(d);
      Object.assign(d, { photo: await small.arrayBuffer(), shown: URL.createObjectURL(small) });
      this.draw();
    } catch {
      new Notice(t("That picture can't be read. Try a JPEG or PNG."));
    }
  }

  private async save(button: HTMLButtonElement): Promise<void> {
    const { drafts, plugin } = this;
    this.pickers.forEach((p) => p.finish());
    for (const [i, d] of drafts.entries()) {
      const paid = parseMoney(d.text);
      if (d.text.trim() && !paid) return void new Notice(t`The price of copy ${i + 1} isn't a number.`);
      d.price = paid?.price;
      if (paid?.currency) d.currency = paid.currency;
    }
    button.disabled = true;
    try {
      await plugin.libraryOf(this.file).savePurchases(this.file, drafts);
      const last = drafts.filter((d) => d.price !== undefined).at(-1)?.currency;
      if (last && !plugin.libraryOf(this.file).currency && codeOfCurrency(last) && last !== plugin.settings.currency) await plugin.save({ currency: last });
      this.close();
    } catch (e) {
      new Notice(t`Couldn't save it: ${(e as Error).message}`);
      button.disabled = false;
    }
  }
}

/** On an item's page: a line for each copy that something is known about. */
export function drawPurchases(el: HTMLElement, plugin: RafPlugin, file: TFile, props: Props): void {
  const library = plugin.libraryOf(file);
  const language = locale();
  const n = slotsOf(props);
  for (let i = 1; i <= n; i++) {
    const p = readPurchase(props, i);
    const facts = [p.price !== undefined ? money(p.price, p.currency ?? library.currency, language) : "", p.bought ? day(p.bought, language) : ""].filter(Boolean).join(" · ");
    if (n < 2 && isBlank(p)) continue;
    const row = el.createDiv("raf-paid");
    if (n > 1) row.createSpan({ cls: "raf-paid-copy", text: t`Copy ${i}` });
    for (const t of p.difference ?? []) row.createSpan({ cls: "raf-tag", text: t });
    if (facts || isBlank(p)) row.createSpan({ text: facts || t("Nothing noted") });
    const bill = library.billFile(p.bill, file);
    if (!p.bill) continue;
    const b = row.createEl("button", { cls: "raf-paid-bill", attr: { "aria-label": n > 1 ? t`Bill of copy ${i}` : t("Bill") } });
    setIcon(b.createSpan(), "receipt");
    b.createSpan({ text: bill ? t("Bill") : t("Bill isn't on this device") });
    b.disabled = !bill;
    if (bill) b.addEventListener("click", () => void plugin.app.workspace.getLeaf("tab").openFile(bill));
  }
  const sum = totals(props);
  const paid = Array.from({ length: n }, (_, i) => readPurchase(props, i + 1).price).filter((x) => x !== undefined).length;
  if (paid > 1) el.createDiv({ cls: "raf-card-facts", text: t`${[...sum].map(([c, x]) => money(x, c || library.currency, language)).join(" + ")} in total` });
}
