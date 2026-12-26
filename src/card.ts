import { MarkdownRenderChild, setIcon, TFile } from "obsidian";
import { FilesView } from "./files-view";
import { draw, itemOf } from "./item";
import { copiesOf, KIND } from "./kinds";
import type RafPlugin from "./main";

const PARTS = ["cover", "status", "progress", "rating", "copies", "files"] as const;
type PartName = (typeof PARTS)[number];

/** The ```raf block at the top of a note: cover, details and controls that edit the note's properties. */
export class BookCard extends MarkdownRenderChild {
  private show: PartName[];
  private drawn = "";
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
    this.files = new FilesView(this.containerEl.createDiv("raf-files"), this.file, this.plugin, this.show.includes("files"));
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
    const now = JSON.stringify([p, i.cover]);
    if (now === this.drawn) return;
    this.drawn = now;

    const el = this.card;
    el.empty();
    const card = el.createDiv(`raf-card is-${i.kind}`);
    if (this.show.includes("cover")) draw(card.createDiv("raf-item"), { ...i, read: 0 });
    const main = card.createDiv("raf-card-main");
    const edit = main.createEl("button", { cls: "clickable-icon raf-card-edit", attr: { "aria-label": "Edit details and cover" } });
    setIcon(edit, "pencil");
    edit.addEventListener("click", () => this.plugin.openForm(this.file));
    main.createDiv({ cls: "raf-card-title", text: i.title });
    if (i.by) main.createDiv({ cls: "raf-card-author", text: i.by });
    if (i.facts) main.createDiv({ cls: "raf-card-facts", text: i.facts });

    if (this.show.includes("status")) {
      const row = main.createDiv("raf-pills");
      for (const s of KIND[i.kind].statuses) {
        const b = row.createEl("button", { cls: "raf-pill", text: s, attr: { "aria-pressed": String(p.status === s) } });
        b.addEventListener("click", () => void library.setStatus(this.file, s));
      }
    }
    if (this.show.includes("progress") && i.kind === "book") this.progress(main, i.pages, Math.max(0, Number(p.progress) || 0));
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
      const n = copiesOf(p);
      const row = main.createDiv("raf-card-copies");
      const button = (icon: string, label: string, by: 1 | -1) => {
        const b = row.createEl("button", { cls: "clickable-icon", attr: { "aria-label": label } });
        setIcon(b, icon);
        b.disabled = n + by < 1;
        b.addEventListener("click", () => void library.addCopy(this.file, by));
      };
      button("minus", "One copy less", -1);
      row.createSpan({ cls: n > 1 ? "raf-tag is-double" : "raf-card-facts", text: n > 1 ? `Duplicate: ${n} copies` : "1 copy" });
      button("plus", "Add another copy", 1);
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
