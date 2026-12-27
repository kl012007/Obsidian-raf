import { Keymap, Modal, Notice, setIcon, Setting, TFile } from "obsidian";
import { fold, toCode } from "./book";
import type { Entry } from "./export";
import { Doc, Duplicate, duplicates, find, toDoc } from "./find";
import { draw, itemOf } from "./item";
import { differences, suggestTags, tagPicker } from "./copy-tags";
import { TRACKING } from "./order";
import { parseKey } from "./purchase";
import { copiesOf, Kind, KIND, KINDS } from "./kinds";
import type { Library } from "./library";
import { libraryPicker } from "./library-modal";
import type RafPlugin from "./main";
import { small, t } from "./words";

const MOST = 80;
/** Shown in the line under the title already, or not worth showing. */
const PLAIN = new Set([
  "type", "title", "subtitle", "originalTitle", "authors", "directors", "artists", "translators", "cast", "publisher", "studio", "label", "year", "pages", "minutes", "format", "discs", "edition", "big",
  "sellPrice", "buyPrice", "received", "stock", "vat", "soldAs",
  "isbn", "barcode", "bookId", "language", "genres", "cover", "url", "added", "status", "rating", "progress", "started", "finished", "lentTo", "lentOn", "dueBack", "copies", "files", "shelves", "series", "volume", "volumes", "issues", "chapters", "seasons", "episodes", "episodesPerSeason", "owned", "progressIn", "creators", "network", "tags", "aliases", "cssclasses",
]);

/** Where something stands, or whatever else the user wrote on it. */
export const placeOf = (props: Record<string, unknown>): string =>
  Object.entries(props).filter(([k, v]) => !PLAIN.has(k) && !parseKey(k) && [v].flat().every((x) => (typeof x === "string" && x) || typeof x === "number") && String(v) && String(v).length < 30)
    .slice(0, 4).map(([k, v]) => `${k} ${[v].flat().join(" and ")}`).join(" · ");

/** Searches everything you have, while you type. */
export class FindModal extends Modal {
  private docs: Doc[] = [];
  private doubles: Duplicate[] = [];
  private kind: Kind | null = null;
  private only: boolean;
  private input!: HTMLInputElement;
  private pills!: HTMLElement;
  private list!: HTMLElement;
  private foot!: HTMLElement;
  private active = 0;
  private library!: Library;

  /** `only` starts with just the duplicates. */
  constructor(private plugin: RafPlugin, only = false) {
    super(plugin.app);
    this.only = only;
  }

  onOpen(): void {
    this.modalEl.addClass("raf-find");
    const { library } = this.plugin;
    this.library = library;
    this.setTitle(t("Search your library"));
    libraryPicker(this.contentEl, this.plugin, () => {
      const query = this.input.value;
      this.contentEl.empty();
      this.onOpen();
      this.input.value = query;
      this.show();
    });
    // Several of the same are what an inventory is for, and what was read doesn't matter there.
    const hidden = library.inventory ? ["copies", ...TRACKING] : [];
    const entries = library.entries().map((e) => (hidden.length ? { ...e, props: Object.fromEntries(Object.entries(e.props).filter(([k]) => !hidden.includes(k))) } : e));
    this.docs = entries.map(toDoc);
    this.doubles = duplicates(entries);

    this.input = this.contentEl.createEl("input", { type: "search", placeholder: t("Title, name, ISBN, shelf…"), cls: "raf-find-input" });
    this.input.enterKeyHint = "search";
    this.pills = this.contentEl.createDiv("raf-pills");
    this.list = this.contentEl.createDiv("raf-search-list");
    this.foot = this.contentEl.createDiv("raf-search-foot");
    this.input.addEventListener("input", () => this.show());
    this.input.addEventListener("keydown", (e) => {
      const rows = this.list.findAll(".raf-search-hit");
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        this.mark(rows, this.active + (e.key === "ArrowDown" ? 1 : -1));
      } else if (e.key === "Enter" && !e.isComposing) {
        e.preventDefault();
        if (Keymap.isModEvent(e)) rows[this.active]?.dispatchEvent(new MouseEvent("click", { ctrlKey: true, metaKey: true }));
        else rows[this.active]?.click();
      }
    });
    this.drawPills();
    this.show();
    this.input.focus();
    // What is written in the notes comes a moment later.
    void (async () => {
      for (const [n, doc] of this.docs.entries()) {
        const { text } = await library.textOf(doc.entry.path);
        doc.entry.text = text;
        doc.text = fold(text);
        if (n % 200 === 199) await new Promise((r) => window.setTimeout(r, 0));
        if (!this.contentEl.isConnected || this.library !== library) return;
      }
      if (this.input.value.trim()) this.show();
    })();
  }

  onClose(): void {
    this.contentEl.empty();
  }

  private drawPills(): void {
    this.pills.empty();
    const pill = (text: string, on: boolean, press: () => void) => {
      const b = this.pills.createEl("button", { cls: "raf-pill", type: "button", text, attr: { "aria-pressed": String(on) } });
      b.addEventListener("click", () => {
        press();
        this.drawPills();
        this.show();
      });
    };
    pill(t("All"), !this.kind && !this.only, () => ([this.kind, this.only] = [null, false]));
    for (const k of KINDS) if (this.docs.some((d) => d.entry.kind === k)) pill(t(KIND[k].many), this.kind === k, () => (this.kind = this.kind === k ? null : k));
    pill(t`Duplicates ${this.doubles.length}`, this.only, () => (this.only = !this.only));
  }

  private show(): void {
    const query = this.input.value.trim();
    const { list, foot } = this;
    list.empty();
    foot.empty();
    const found = find(this.kind ? this.docs.filter((d) => d.entry.kind === this.kind) : this.docs, query);
    if (this.only) {
      const fits = new Set(found.map((m) => m.doc.entry));
      const groups = this.doubles.filter((g) => g.entries.some((e) => fits.has(e)));
      for (const g of groups.slice(0, MOST)) {
        const { kind } = g.entries[0];
        const head = list.createDiv("raf-find-why");
        setIcon(head.createSpan(), "copy");
        head.createSpan({ text: `${t(KIND[kind].one)}: ${/^ISBN/.test(g.why) ? g.why : small(g.why[0]) + g.why.slice(1)}` });
        for (const e of g.entries) this.row(e);
      }
      if (!groups.length) list.createEl("p", { cls: "raf-empty", text: this.doubles.length ? t("No duplicates like that.") : t("You have everything only once.") });
    } else {
      for (const { doc, snippet } of found.slice(0, MOST)) this.row(doc.entry, snippet);
      if (found.length > MOST) list.createEl("p", { cls: "raf-empty", text: t`And ${found.length - MOST} more. Type more to find the right one.` });
      if (!found.length) list.createEl("p", { cls: "raf-empty", text: query ? t("You don't have that.") : t("Nothing in your library yet.") });
    }
    this.mark(list.findAll(".raf-search-hit"), 0);
    if (query && !this.only) {
      foot.createEl("button", { text: toCode(query) ? t("Look it up online to add it") : t`Search online for “${query.length > 24 ? `${query.slice(0, 24)}…` : query}”` }).addEventListener("click", () => {
        this.close();
        if (this.kind) this.plugin.lastKind = this.kind;
        this.plugin.openSearch(query);
      });
    }
  }

  private mark(rows: HTMLElement[], n: number): void {
    this.active = Math.max(0, Math.min(rows.length - 1, n));
    rows.forEach((r, i) => r.toggleClass("is-active", i === this.active));
    if (n) rows[this.active]?.scrollIntoView({ block: "nearest" });
  }

  private row(entry: Entry, snippet?: string): void {
    const file = this.app.vault.getFileByPath(entry.path);
    if (!file) return;
    const item = itemOf(this.library, file);
    const row = this.list.createEl("button", { cls: "raf-search-hit" });
    draw(row.createDiv("raf-item"), { ...item, read: 0, copies: 1, stock: undefined, tag: undefined });
    const text = row.createDiv("raf-search-text");
    text.createDiv({ cls: "raf-search-title", text: item.title });
    const code = toCode(entry.props.isbn) ?? toCode(entry.props.barcode);
    text.createDiv({ cls: "raf-search-meta", text: [item.by, item.facts].filter(Boolean).join(" · ") });
    if (snippet) text.createDiv({ cls: "raf-search-meta raf-find-snippet", text: snippet });
    const tags = text.createDiv("raf-search-tags");
    const doubles = this.doubles.filter((d) => d.entries.includes(entry));
    const copies = copiesOf(entry.props);
    if (copies > 1) tags.createSpan({ cls: "raf-tag is-double", text: t`Duplicate: ${copies} copies` });
    if (doubles.some((d) => d.entries.length > 1)) tags.createSpan({ cls: "raf-tag is-double", text: t("Duplicate: in several notes") });
    const goods = item.stock === undefined ? [] : [item.tag, t`${item.stock} in stock`];
    for (const tag of [...goods, ...differences(entry.props), item.lent ? t`Lent to ${item.lent}` : "", t(item.status), placeOf(entry.props), code]) if (tag) tags.createSpan({ cls: "raf-tag", text: tag });
    row.addEventListener("click", (e) => {
      this.close();
      void this.plugin.openBook(file, Keymap.isModEvent(e));
    });
  }
}

/** Says that something is there already, and lets the user decide whether this is a second copy. */
export class DuplicateModal extends Modal {
  constructor(private plugin: RafPlugin, private file: TFile) {
    super(plugin.app);
  }

  onOpen(): void {
    const library = this.plugin.libraryOf(this.file);
    const item = itemOf(library, this.file);
    const props = library.props(this.file) ?? {};
    const copies = copiesOf(props);
    this.modalEl.addClass("raf-find");
    this.setTitle(this.plugin.libraries.length > 1 ? t`Already in ${library.name}` : t("You have this already"));
    const row = this.contentEl.createDiv("raf-double");
    draw(row.createDiv("raf-item"), { ...item, read: 0, copies: 1, stock: undefined, tag: undefined });
    const text = row.createDiv("raf-search-text");
    text.createDiv({ cls: "raf-search-title", text: item.title });
    const { inventory } = library;
    for (const line of [[item.by, item.facts].filter(Boolean).join(" · "), placeOf(props), inventory ? [item.tag, t`${item.stock ?? 0} in stock`].filter(Boolean).join(" · ") : copies > 1 ? "" : t("1 copy"), ...differences(props)]) if (line) text.createDiv({ cls: "raf-search-meta", text: line });
    const tags: string[] = [];
    if (!inventory) this.contentEl.createDiv({ cls: "raf-search-meta", text: t("If this is another copy, what sets it apart?") });
    const picker = inventory ? null : tagPicker(this.contentEl, tags, suggestTags(library.entries(), item.kind), t("Tag for the new copy"));
    const foot = new Setting(this.contentEl);
    foot.settingEl.addClass("raf-export-done");
    foot.addButton((b) =>
      b.setButtonText(inventory ? t("Add 1 to stock") : t("Add another copy")).onClick(async () => {
        picker?.finish();
        this.close();
        new Notice(t`${item.title}: now ${await library.addCopy(this.file, 1, [], tags)} ${inventory ? t("in stock") : t("copies")}`);
        await this.plugin.openBook(this.file);
      })
    );
    foot.addButton((b) =>
      b.setButtonText(t("Open it")).setCta().onClick(() => {
        this.close();
        void this.plugin.openBook(this.file);
      })
    );
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
