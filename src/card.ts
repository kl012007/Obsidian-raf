import { getLanguage, MarkdownRenderChild, Notice, Platform, setIcon, TFile } from "obsidian";
import { FilesView } from "./files-view";
import { draw, itemOf } from "./item";
import { copiesOf, KIND } from "./kinds";
import type RafPlugin from "./main";
import { cents, parseRate, sumsOf } from "./order";
import { isBlank, money, parseKey, parseMoney, readPurchase, slotsOf, typedPrice } from "./purchase";
import { drawPurchases } from "./purchase-modal";
import type { Props } from "./sync-core";
import { MOST_PARTS, parseRanges, partsOf, Reach, reachOf, seasonAt, toRanges } from "./track";

const PARTS = ["cover", "status", "progress", "rating", "copies", "files"] as const;
const MOST_CHIPS = 300;
type PartName = (typeof PARTS)[number];

/** The ```raf block at the top of a note: cover, details and controls that edit the note's properties. */
export class BookCard extends MarkdownRenderChild {
  private show: PartName[];
  private drawn = "";
  private open = false;
  private card: HTMLElement;
  private files: FilesView | null = null;

  constructor(el: HTMLElement, source: string, private file: TFile, private plugin: RafPlugin) {
    super(el);
    const line = source.match(/^\s*show\s*:\s*(.+)$/m)?.[1];
    this.card = el.createDiv();
    this.show = line ? PARTS.filter((p) => line.toLowerCase().includes(p)) : [...PARTS];
  }

  onload(): void {
    this.registerEvent(this.plugin.app.metadataCache.on("changed", (f) => f === this.file && this.draw()));
    // Linked files always show, or linking would seem to do nothing.
    this.files = new FilesView(this.containerEl.createDiv("raf-files"), this.file, this.plugin, this.show.includes("files") && !this.plugin.libraryOf(this.file).inventory);
    this.register(() => this.files?.stop());
    this.registerEvent(this.plugin.app.workspace.on("layout-change", () => this.files?.hush()));
    // A cover may have arrived. Links to it work a moment later.
    this.registerEvent(this.plugin.app.vault.on("create", () => void window.setTimeout(() => this.draw(), 400)));
    this.draw();
  }

  private set(change: (fm: Record<string, unknown>) => void): void {
    void this.plugin.app.fileManager.processFrontMatter(this.file, change);
  }

  private draw(): void {
    this.files?.update();
    const library = this.plugin.libraryOf(this.file);
    const p = library.props(this.file) ?? {};
    const i = itemOf(library, this.file);
    const now = JSON.stringify([p, i.cover, i.stock, library.use]);
    if (now === this.drawn) return;
    this.drawn = now;

    const el = this.card;
    el.empty();
    const card = el.createDiv(`raf-card is-${KIND[i.kind].like}`);
    if (this.show.includes("cover")) draw(card.createDiv("raf-item"), { ...i, read: 0, stock: undefined, tag: undefined });
    const main = card.createDiv("raf-card-main");
    const edit = main.createEl("button", { cls: "clickable-icon raf-card-edit", attr: { "aria-label": "Edit details and cover" } });
    setIcon(edit, "pencil");
    edit.addEventListener("click", () => this.plugin.openForm(this.file));
    main.createDiv({ cls: "raf-card-title", text: i.title });
    if (i.by) main.createDiv({ cls: "raf-card-author", text: i.by });
    if (i.facts) main.createDiv({ cls: "raf-card-facts", text: i.facts });

    // Beside the cover, a phone has room for one field in a row.
    if (library.inventory) return this.goods(Platform.isPhone ? card.createDiv("raf-goods-wide") : main, p);
    if (this.show.includes("status")) {
      const row = main.createDiv("raf-pills");
      for (const s of KIND[i.kind].statuses) {
        const b = row.createEl("button", { cls: "raf-pill", text: s, attr: { "aria-pressed": String(p.status === s) } });
        b.addEventListener("click", () => void library.setStatus(this.file, s));
      }
    }
    if (this.show.includes("progress")) {
      const at = Math.max(0, Number(p.progress) || 0);
      const reach = reachOf(p);
      if (reach?.word === "page") this.progress(main, reach.total, at);
      else if (reach) this.parts(main, reach, at, p);
      this.owned(main, p);
    }
    if (this.show.includes("rating")) {
      const row = main.createDiv("raf-stars");
      for (let n = 1; n <= 5; n++) {
        const b = row.createEl("button", { cls: `raf-star${n <= i.rating ? " is-on" : ""}`, attr: { "aria-label": `${n} of 5` } });
        setIcon(b, "star");
        // Tapping the current rating again clears it.
        b.addEventListener("click", () => this.set((fm) => (fm.rating = n === i.rating ? null : n)));
      }
    }
    if (this.show.includes("copies")) {
      const n = Math.max(copiesOf(p), slotsOf(p));
      const row = main.createDiv("raf-card-copies");
      const count = row.createDiv("raf-card-count");
      const button = (icon: string, label: string, by: 1 | -1) => {
        const b = count.createEl("button", { cls: "clickable-icon", attr: { "aria-label": label } });
        setIcon(b, icon);
        b.disabled = n + by < 1;
        b.addEventListener("click", () => {
          // Taking one away must not lose what was noted about it.
          if (by < 0 && !isBlank(readPurchase(p, n))) this.plugin.openPurchases(this.file);
          else void library.addCopy(this.file, by);
        });
      };
      button("minus", "One copy less", -1);
      count.createSpan({ cls: n > 1 ? "raf-tag is-double" : "raf-card-facts", text: n > 1 ? `Duplicate: ${n} copies` : "1 copy" });
      button("plus", "Add another copy", 1);
      const buy = row.createEl("button", { cls: "raf-paid-edit" });
      setIcon(buy.createSpan(), "receipt");
      buy.createSpan({ text: Array.from({ length: n }, (_, c) => readPurchase(p, c + 1)).every(isBlank) ? "Add tags, price or bill" : "Tags, price and bill" });
      buy.addEventListener("click", () => this.plugin.openPurchases(this.file));
      if (Object.keys(p).some((k) => parseKey(k))) drawPurchases(main.createDiv("raf-paid-list"), this.plugin, this.file, p);
    }
  }

  /** In an inventory: how many there are and what one costs, instead of everything about reading. */
  private goods(main: HTMLElement, p: Props): void {
    const library = this.plugin.libraryOf(this.file);
    const g = library.goodsOf(p);
    const language = getLanguage();
    const box = main.createDiv("raf-goods");
    const cell = (name: string) => {
      const c = box.createDiv("raf-goods-cell");
      c.createDiv({ cls: "raf-stat-text", text: name });
      return c.createDiv("raf-goods-value");
    };
    const save = (change: Parameters<typeof library.saveGoods>[1]) => void library.saveGoods(this.file, change).catch((e) => new Notice(`Couldn't save it: ${(e as Error).message}`));

    const stock = cell("In stock");
    const step = (icon: string, label: string, by: number) => {
      const b = stock.createEl("button", { cls: "clickable-icon", attr: { "aria-label": label } });
      setIcon(b, icon);
      b.addEventListener("click", () => save({ stock: g.stock + by }));
    };
    step("minus", "One less in stock", -1);
    const count = stock.createEl("input", { type: "number", value: String(g.stock), attr: { "aria-label": "In stock" } });
    count.inputMode = "numeric";
    count.toggleClass("is-wrong", g.stock < 0);
    count.addEventListener("change", () => {
      const n = Math.round(Number(count.value));
      if (count.value.trim() && Number.isFinite(n)) save({ stock: n });
      else count.value = String(g.stock);
    });
    step("plus", "One more in stock", 1);

    const amount = (name: string, now: number | undefined, key: "sell" | "buy") => {
      const input = cell(name).createEl("input", { type: "text", placeholder: "–", value: now === undefined ? "" : typedPrice(now, language), attr: { "aria-label": name } });
      input.inputMode = "decimal";
      if (library.currency) input.insertAdjacentElement("afterend", createSpan({ cls: "raf-card-facts", text: library.currency }));
      input.addEventListener("change", () => {
        const read = parseMoney(input.value);
        if (input.value.trim() && !read) return void new Notice(`“${input.value}” isn't a price.`);
        save({ [key]: read ? read.price : null });
      });
    };
    amount("Sell price", g.sell, "sell");
    amount("Buy price", g.buy, "buy");
    if (library.vat !== undefined || p.vat !== undefined) {
      const input = cell("VAT %").createEl("input", { type: "text", value: String(g.vat ?? 0), attr: { "aria-label": "VAT in percent" } });
      input.inputMode = "decimal";
      input.addEventListener("change", () => {
        const rate = parseRate(input.value);
        if (input.value.trim() && rate === undefined) return void new Notice("VAT is a percentage from 0 to 100.");
        // The library's own rate isn't written down, so that it can still change.
        save({ vat: rate === undefined || rate === library.vat ? null : rate });
      });
    }
    const sold = g.received - g.stock;
    main.createDiv({ cls: "raf-card-facts", text: [sold ? `${sold} sold of ${g.received}` : "None sold yet", g.sell !== undefined && g.buy !== undefined && g.sell ? `${money(cents(sumsOf({ lines: [{ item: "", title: "", quantity: 1, price: g.sell, buy: g.buy, vat: g.vat }], included: library.vatIncluded, payments: {} }).profit ?? 0), library.currency, language)} profit on each` : ""].filter(Boolean).join(" · ") });
    const sell = main.createEl("button", { cls: "raf-goods-sell mod-cta" });
    setIcon(sell.createSpan(), "shopping-cart");
    sell.createSpan({ text: "Sell" });
    sell.addEventListener("click", () => this.plugin.openOrder(this.file));
  }

  /** Episodes, volumes, issues or chapters, one at a time. */
  private parts(main: HTMLElement, { word, total }: Reach, at: number, p: Props): void {
    const library = this.plugin.libraryOf(this.file);
    const save = (n: number) => {
      const to = Math.max(0, Math.min(total || MOST_PARTS, Math.round(n) || 0));
      if (to !== at) void library.setProgress(this.file, to);
    };
    const row = main.createDiv("raf-progress raf-parts");
    if (p.type === "manga") {
      const unit = row.createEl("select", { cls: "dropdown", attr: { "aria-label": "Count by" } });
      for (const u of ["volume", "chapter"]) unit.createEl("option", { value: u, text: u === "volume" ? "Volume" : "Chapter" });
      unit.value = word === "chapter" ? "chapter" : "volume";
      unit.addEventListener("change", () => this.set((fm) => {
        // Another way of counting starts over.
        if (unit.value === "chapter") fm.progressIn = "chapters";
        else delete fm.progressIn;
        fm.progress = 0;
      }));
    } else row.createSpan({ text: word[0].toUpperCase() + word.slice(1) });
    const steps = row.createSpan("raf-parts-steps");
    const less = steps.createEl("button", { cls: "clickable-icon", attr: { "aria-label": `One ${word} back` } });
    setIcon(less, "minus");
    less.disabled = at < 1;
    less.addEventListener("click", () => save(at - 1));
    const box = steps.createEl("input", { type: "number", attr: { min: "0", "aria-label": `Last ${word}` } });
    box.inputMode = "numeric";
    box.value = String(at);
    box.addEventListener("change", () => save(+box.value));
    if (total) steps.createSpan({ text: `/ ${total}` });
    const more = steps.createEl("button", { cls: "clickable-icon", attr: { "aria-label": `Next ${word}` } });
    setIcon(more, "plus");
    more.disabled = !!total && at >= total;
    more.addEventListener("click", () => save(at + 1));
    if (total) main.createDiv("raf-parts-bar").setCssProps({ "--raf-read": `${Math.min(100, (at / total) * 100)}%` });
    const season = word === "episode" && at ? seasonAt(p.episodesPerSeason, at) : "";
    if (season) main.createDiv({ cls: "raf-card-facts", text: season });
  }

  /** Which volumes, issues or seasons are on the shelf. */
  private owned(main: HTMLElement, p: Props): void {
    const parts = partsOf(p);
    if (!parts || (parts.word === "season" && parts.total < 2 && !p.owned)) return;
    const library = this.plugin.libraryOf(this.file);
    const have = parseRanges(p.owned);
    const most = Math.min(MOST_CHIPS, Math.max(parts.total, ...[...have].map((n) => n + (parts.total ? 0 : 1)), parts.total ? 0 : 5));
    const box = main.createEl("details", { cls: "raf-owned" });
    box.open = this.open;
    box.addEventListener("toggle", () => (this.open = box.open));
    const missing = parts.total ? parts.total - [...have].filter((n) => n <= parts.total).length : 0;
    box.createEl("summary", { text: `${have.size}${parts.total ? ` of ${parts.total}` : ""} ${parts.word}${(parts.total || have.size) === 1 ? "" : "s"} on your shelf${missing && have.size ? ` · ${missing} missing` : ""}` });
    const input = box.createEl("input", { type: "text", placeholder: "Such as 1-12, 15", value: toRanges(have), attr: { "aria-label": `${parts.word[0].toUpperCase()}${parts.word.slice(1)}s you have` } });
    input.addEventListener("change", () => void library.setOwned(this.file, () => parseRanges(input.value)));
    const chips = box.createDiv("raf-owned-chips");
    for (let n = 1; n <= most; n++) {
      const b = chips.createEl("button", { text: String(n), attr: { "aria-pressed": String(have.has(n)), "aria-label": `${parts.word} ${n}` } });
      b.addEventListener("click", () => void library.setOwned(this.file, (all) => {
        if (!all.delete(n)) all.add(n);
        return all;
      }));
    }
    if (parts.total && missing) {
      const every = box.createEl("button", { cls: "raf-owned-all", text: "I have them all" });
      every.addEventListener("click", () => void library.setOwned(this.file, () => parseRanges(`1-${parts.total}`)));
    }
  }

  private progress(main: HTMLElement, pages: number, at: number): void {
    const row = main.createDiv("raf-progress");
    const max = pages || 100;
    const slider = row.createEl("input", { type: "range", attr: { min: "0", max: String(max), "aria-label": "Page reached" } });
    const paint = (n: number) => slider.setCssProps({ "--raf-read": `${Math.min(100, (n / max) * 100)}%` });
    slider.value = String(Math.min(max, at));
    paint(at);
    const box = row.createEl("input", { type: "number", attr: { min: "0", "aria-label": "Page reached" } });
    box.inputMode = "numeric";
    box.value = String(at);
    row.createSpan({ text: pages ? `/ ${pages}` : "%" });
    const save = (n: number) => {
      const page = Math.max(0, Math.min(max, Math.round(n) || 0));
      if (page !== at) this.set((fm) => (fm.progress = page));
    };
    slider.addEventListener("input", () => {
      box.value = slider.value;
      paint(+slider.value);
    });
    slider.addEventListener("change", () => save(+slider.value));
    box.addEventListener("change", () => save(+box.value));
  }
}
