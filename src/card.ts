import { MarkdownRenderChild, setIcon, TFile } from "obsidian";
import type RafPlugin from "./main";
import { STATUSES } from "./template";

const PARTS = ["cover", "status", "progress", "rating"] as const;
type PartName = (typeof PARTS)[number];

/** The ```raf block at the top of a book's note: cover, details and controls that edit the note's properties. */
export class BookCard extends MarkdownRenderChild {
  private show: PartName[];
  private drawn = "";

  constructor(el: HTMLElement, source: string, private file: TFile, private plugin: RafPlugin) {
    super(el);
    const line = source.match(/^\s*show\s*:\s*(.+)$/m)?.[1];
    this.show = line ? PARTS.filter((p) => line.toLowerCase().includes(p)) : [...PARTS];
  }

  onload(): void {
    this.registerEvent(this.plugin.app.metadataCache.on("changed", (f) => f === this.file && this.draw()));
    this.registerEvent(this.plugin.app.vault.on("create", () => (this.drawn = ""))); // a cover may have arrived
    this.draw();
  }

  private set(change: (fm: Record<string, unknown>) => void): void {
    void this.plugin.app.fileManager.processFrontMatter(this.file, change);
  }

  private draw(): void {
    const { library } = this.plugin;
    const p = library.props(this.file) ?? {};
    const cover = library.coverSrc(this.file);
    const now = JSON.stringify([p, cover]);
    if (now === this.drawn) return;
    this.drawn = now;

    const el = this.containerEl;
    el.empty();
    const card = el.createDiv("raf-card");
    if (this.show.includes("cover") && cover) {
      const img = card.createEl("img", { cls: "raf-card-cover", attr: { alt: "", referrerpolicy: "no-referrer" } });
      img.addEventListener("error", () => img.remove());
      img.src = cover;
    }
    const main = card.createDiv("raf-card-main");
    main.createDiv({ cls: "raf-card-title", text: library.title(this.file) });
    const authors = [p.authors].flat().filter(Boolean).join(", ");
    if (authors) main.createDiv({ cls: "raf-card-author", text: authors });
    const pages = Number(p.pages) || 0;
    const facts = [p.publisher, p.year, pages ? `${pages} pages` : null, p.language].filter(Boolean).join(" · ");
    if (facts) main.createDiv({ cls: "raf-card-facts", text: facts });

    if (this.show.includes("status")) {
      const row = main.createDiv("raf-pills");
      for (const s of STATUSES) {
        const b = row.createEl("button", { cls: "raf-pill", text: s, attr: { "aria-pressed": String(p.status === s) } });
        b.addEventListener("click", () => void library.setStatus(this.file, s));
      }
    }
    if (this.show.includes("progress")) {
      const at = Math.max(0, Number(p.progress) || 0);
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
    if (this.show.includes("rating")) {
      const rating = Number(p.rating) || 0;
      const row = main.createDiv("raf-stars");
      for (let n = 1; n <= 5; n++) {
        const b = row.createEl("button", { cls: `raf-star${n <= rating ? " is-on" : ""}`, attr: { "aria-label": `${n} of 5` } });
        setIcon(b, "star");
        // Tapping the current rating again clears it.
        b.addEventListener("click", () => this.set((fm) => (fm.rating = n === rating ? null : n)));
      }
    }
  }
}
