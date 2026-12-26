import { Modal, Notice, Setting } from "obsidian";
import { BookData, findIsbn, toCode, toIsbn13, withCode } from "./book";
import { DuplicateModal } from "./find-modal";
import { kindTabs } from "./form";
import { isPrint, Kind, KIND } from "./kinds";
import { lookupCode, SearchHit, searchText, SourceReport } from "./lookup";
import { libraryPicker } from "./library-modal";
import type RafPlugin from "./main";
import { small, t } from "./words";

/** Finds something by name or code. */
export class SearchModal extends Modal {
  private run = 0;
  private template: string | undefined;

  /** `code` is one that no source knew: what gets picked is saved under it. */
  constructor(private plugin: RafPlugin, private query: string, private code: string | undefined, private kind: Kind) {
    super(plugin.app);
  }

  onOpen(): void {
    this.modalEl.addClass("raf-search");
    this.setTitle(this.plugin.library.inventory ? t("Add to your inventory") : t("Add to your shelf"));
    libraryPicker(this.contentEl, this.plugin, () => {
      this.query = input.value.trim();
      this.template = undefined;
      this.onClose();
      this.onOpen();
    }, t("Add to"));
    kindTabs(this.contentEl, this.kind, (k) => {
      this.kind = k;
      this.plugin.lastKind = k;
      this.template = undefined;
      this.onKind();
      if (input.value.trim()) void this.search(input.value.trim(), list, foot);
    });
    const form = this.contentEl.createEl("form", { cls: "raf-search-form" });
    const input = form.createEl("input", { type: "search", value: this.query });
    input.enterKeyHint = "search";
    form.createEl("button", { text: t("Search"), type: "submit", cls: "mod-cta" });

    const names = this.plugin.library.templateNames();
    const template = new Setting(this.contentEl).setName(t("Page template"));
    template.settingEl.toggle(this.plugin.settings.chooseTemplate && names.length > 1);
    this.onKind = () => {
      input.placeholder = t`Title, ${small(t(KIND[this.kind].creatorLabel))} or ${isPrint(this.kind) ? t("ISBN") : t("barcode")}`;
      template.clear().addDropdown((d) => {
        names.forEach((n) => d.addOption(n, n));
        d.setValue(this.plugin.library.templateFor(this.kind)).onChange((v) => (this.template = v));
      });
    };
    this.onKind();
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

  /** Set up by onOpen: puts the chosen kind's words and template in place. */
  private onKind = (): void => {};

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
    const code = findIsbn(query) ?? toCode(query);
    let hits: SearchHit[];
    let report: SourceReport[];
    if (code) {
      const r = await lookupCode(code, opts);
      hits = r.book.title ? [{ books: [r.book], merged: r.book }] : [];
      report = r.report;
    } else ({ hits, report } = await searchText(query, opts, this.kind));
    if (run !== this.run) return;

    list.empty();
    if (!hits.length) list.createEl("p", { cls: "raf-empty", text: t("Nothing found.") });
    for (const hit of hits.slice(0, 30)) this.row(list, hit, !!code);

    const problems = report.filter((r) => r.state === "failed");
    if (problems.length) foot.createEl("p", { text: t`No answer from ${problems.map((r) => `${r.name} (${r.error})`).join(", ")}.` });
    foot.createEl("button", { text: hits.length ? t("Not here? Add it yourself") : t("Add it yourself") }).addEventListener("click", () => {
      const own = code ?? this.code;
      const draft: BookData = { source: "", kind: code && toIsbn13(code) && !isPrint(this.kind) ? "book" : this.kind, title: code ? "" : query };
      this.close();
      this.plugin.openForm(own ? withCode(draft, own) : draft);
    });
  }

  private row(list: HTMLElement, hit: SearchHit, complete: boolean): void {
    const { merged: b } = hit;
    const row = list.createEl("button", { cls: "raf-search-hit" });
    const cover = row.createDiv(`raf-search-cover${b.kind === "music" ? " is-square" : ""}`);
    if (b.cover) {
      const img = cover.createEl("img", { attr: { loading: "lazy", alt: "", referrerpolicy: "no-referrer" } });
      img.addEventListener("error", () => img.remove());
      img.src = b.cover;
    }
    const text = row.createDiv("raf-search-text");
    text.createDiv({ cls: "raf-search-title", text: b.title });
    text.createDiv({ cls: "raf-search-meta", text: [b.authors?.join(", "), b.publisher, b.year, b.whole && b.kind === "comic" ? b.language : "", b.whole && b.volumes ? t`${b.volumes} volumes` : "", b.whole && b.issues ? t`${b.issues} issues` : "", b.episodes ? t`${b.episodes} episodes` : "", b.format, b.discs && b.discs > 1 ? t`${b.discs} discs` : "", b.edition].filter(Boolean).join(" · ") });
    const tags = text.createDiv("raf-search-tags");
    if (this.plugin.library.find(b)) tags.createSpan({ cls: "raf-tag is-owned", text: this.plugin.library.inventory ? t("In your inventory") : t("On your shelf") });
    for (const s of b.source.split(", ")) tags.createSpan({ cls: "raf-tag", text: s });
    row.addEventListener("click", () => {
      void this.add(() => (complete && !this.code ? this.plugin.library.add(b, this.template) : this.plugin.library.addHit(hit, this.template, this.code)), row);
    });
  }

  private async add(work: () => ReturnType<RafPlugin["library"]["add"]>, el: HTMLElement): Promise<void> {
    if (this.contentEl.hasClass("is-busy")) return;
    this.contentEl.addClass("is-busy");
    el.addClass("is-loading");
    try {
      const { state, file } = await work();
      this.close();
      if (state === "exists" && file) {
        if (this.code) this.plugin.sync.solve(this.code, file);
        return new DuplicateModal(this.plugin, file).open();
      }
      if (file) await this.plugin.added(file, this.code);
    } catch (e) {
      new Notice(t`Couldn't add it: ${(e as Error).message}`);
      this.contentEl.removeClass("is-busy");
      el.removeClass("is-loading");
    }
  }
}
