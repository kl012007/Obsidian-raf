import { Modal, Notice, Setting } from "obsidian";
import { BookData, findIsbn } from "./book";
import { lookupIsbn, SearchHit, searchText, SourceReport } from "./lookup";
import type RafPlugin from "./main";

/** Finds a book by name or ISBN, or adds one by hand. */
export class SearchModal extends Modal {
  private run = 0;
  private template: string;

  /** `isbn` is one that no source knew: the book that gets picked is saved under it. */
  constructor(private plugin: RafPlugin, private query = "", private isbn?: string) {
    super(plugin.app);
    this.template = plugin.settings.template;
  }

  onOpen(): void {
    this.modalEl.addClass("raf-search");
    this.setTitle("Add a book");
    const form = this.contentEl.createEl("form", { cls: "raf-search-form" });
    const input = form.createEl("input", { type: "search", placeholder: "Title, author or ISBN", value: this.query });
    input.enterKeyHint = "search";
    form.createEl("button", { text: "Search", type: "submit", cls: "mod-cta" });

    const names = this.plugin.library.templateNames();
    if (this.plugin.settings.chooseTemplate && names.length > 1) {
      new Setting(this.contentEl).setName("Page template").addDropdown((d) => {
        names.forEach((n) => d.addOption(n, n));
        d.setValue(names.includes(this.template) ? this.template : names[0]).onChange((v) => (this.template = v));
        this.template = d.getValue();
      });
    }
    const list = this.contentEl.createDiv("raf-search-list");
    const foot = this.contentEl.createDiv("raf-search-foot");

    form.addEventListener("submit", (e) => {
      e.preventDefault();
      input.blur(); // puts the phone's keyboard away
      void this.search(input.value.trim(), list, foot);
    });
    input.focus();
    if (this.query) void this.search(this.query, list, foot);
  }

  onClose(): void {
    this.run++;
    this.contentEl.empty();
  }

  private async search(query: string, list: HTMLElement, foot: HTMLElement): Promise<void> {
    if (!query) return;
    const run = ++this.run;
    list.empty();
    foot.empty();
    for (let i = 0; i < 3; i++) list.createDiv("raf-search-hit is-loading");
    const opts = this.plugin.lookupOptions();
    const isbn = findIsbn(query);
    let hits: SearchHit[];
    let report: SourceReport[];
    if (isbn) {
      const r = await lookupIsbn(isbn, opts);
      hits = r.book.title ? [{ books: [r.book], merged: r.book }] : [];
      report = r.report;
    } else ({ hits, report } = await searchText(query, opts));
    if (run !== this.run) return;

    list.empty();
    if (!hits.length) list.createEl("p", { cls: "raf-empty", text: "Nothing found." });
    for (const hit of hits.slice(0, 30)) this.row(list, hit, !!isbn);

    const problems = report.filter((r) => r.state === "failed");
    if (problems.length) foot.createEl("p", { text: `No answer from ${problems.map((r) => `${r.name} (${r.error})`).join(", ")}.` });
    const byHand = foot.createEl("button", { text: `Add “${isbn ?? query}” by hand` });
    byHand.addEventListener("click", () => {
      const code = isbn ?? this.isbn;
      void this.add(() => this.plugin.library.add({ source: "", title: query, ...(code ? { isbn: code } : {}) }, this.template), byHand);
    });
  }

  private row(list: HTMLElement, hit: SearchHit, complete: boolean): void {
    const { merged: b } = hit;
    const row = list.createEl("button", { cls: "raf-search-hit" });
    const cover = row.createDiv("raf-search-cover");
    if (b.cover) {
      const img = cover.createEl("img", { attr: { loading: "lazy", alt: "", referrerpolicy: "no-referrer" } });
      img.addEventListener("error", () => img.remove());
      img.src = b.cover;
    }
    const text = row.createDiv("raf-search-text");
    text.createDiv({ cls: "raf-search-title", text: b.title });
    text.createDiv({ cls: "raf-search-meta", text: [b.authors?.join(", "), b.publisher, b.year].filter(Boolean).join(" · ") });
    const tags = text.createDiv("raf-search-tags");
    if (this.plugin.library.find(b)) tags.createSpan({ cls: "raf-tag is-owned", text: "On your shelf" });
    for (const s of b.source.split(", ")) tags.createSpan({ cls: "raf-tag", text: s });
    row.addEventListener("click", () => {
      const pick: SearchHit = this.isbn ? withIsbn(hit, this.isbn) : hit;
      void this.add(() => (complete ? this.plugin.library.add(b, this.template) : this.plugin.library.addHit(pick, this.template)), row);
    });
  }

  private async add(work: () => ReturnType<RafPlugin["library"]["add"]>, el: HTMLElement): Promise<void> {
    if (this.contentEl.hasClass("is-busy")) return;
    this.contentEl.addClass("is-busy");
    el.addClass("is-loading");
    try {
      const { state, file, title } = await work();
      if (state === "exists") new Notice(`${title} is already on your shelf`);
      this.close();
      if (file) await this.plugin.openBook(file);
    } catch (e) {
      new Notice(`Couldn't add the book: ${(e as Error).message}`);
      this.contentEl.removeClass("is-busy");
      el.removeClass("is-loading");
    }
  }
}

/** The scanned copy's ISBN replaces the one of whichever edition the source had. */
const withIsbn = (hit: SearchHit, isbn: string): SearchHit => {
  const set = (b: BookData): BookData => ({ ...b, isbn });
  return { books: hit.books.map(set), merged: set(hit.merged) };
};
