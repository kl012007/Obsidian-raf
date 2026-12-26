import { BasesEntry, BasesView, Keymap, Menu, QueryController, setIcon, TFile } from "obsidian";
import type RafPlugin from "./main";
import { STATUSES } from "./template";

export const SHELF = "raf-shelf";

/** Quiet cloth colours for spines and for books without a cover. */
const CLOTH = ["#3f4a5a", "#7a5548", "#56694f", "#8a6d3b", "#5d4a66", "#2f5d62", "#8c4a4a", "#6b6a5e", "#39516f", "#a0785a"];

const hue = (s: string): number => [...s].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 7);

interface ShelfBook {
  file: TFile;
  title: string;
  author: string;
  cover: string | null;
  pages: number;
  read: number;
  status: string;
}

/** The library as shelves. It is a Bases view, so filters, sorting and grouping are Obsidian's own. */
export class ShelfView extends BasesView {
  type = SHELF;
  private root: HTMLElement;
  private drawn = "";

  constructor(controller: QueryController, parent: HTMLElement, private plugin: RafPlugin) {
    super(controller);
    this.root = parent.createDiv("raf-shelf");
  }

  onunload(): void {
    this.root.remove();
  }

  onDataUpdated(): void {
    const spines = this.config.get("look") === "spines";
    const size = Number(this.config.get("size")) || 150;
    const captions = this.config.get("captions") === true;
    const groups = this.data.groupedData.map((g) => ({
      name: g.hasKey() ? String(g.key) : "",
      books: g.entries.map((e) => this.read(e)),
    }));
    // Status groups follow the life of a book instead of the alphabet.
    const order = (name: string) => ["reading", ...STATUSES].indexOf(name);
    if (groups.some((g) => order(g.name) >= 0)) {
      groups.sort((a, b) => (order(a.name) + 1 || 99) - (order(b.name) + 1 || 99));
    }

    const now = JSON.stringify([spines, size, captions, groups.map((g) => [g.name, g.books.map((b) => ({ ...b, file: b.file.path }))])]);
    if (now === this.drawn) return; // Typing in a note updates the data without changing the shelf.
    this.drawn = now;

    const top = this.root.scrollTop;
    this.root.empty();
    this.root.setCssProps({ "--raf-chosen": `${size}px` });
    this.root.toggleClass("is-spines", spines);
    this.root.toggleClass("has-captions", captions && !spines);
    this.header(groups.reduce((n, g) => n + g.books.length, 0), spines);
    if (!groups.some((g) => g.books.length)) this.empty();
    for (const g of groups) {
      if (!g.books.length) continue;
      const section = this.root.createDiv("raf-section");
      if (g.name) {
        const h = section.createDiv("raf-section-head");
        h.createSpan({ text: g.name === "null" ? "No status" : g.name });
        h.createSpan({ cls: "raf-count", text: String(g.books.length) });
      }
      const row = section.createDiv("raf-row");
      for (const b of g.books) {
        if (spines) this.spine(row, b);
        else this.cover(row, b);
      }
    }
    this.root.scrollTop = top;
  }

  private read(e: BasesEntry): ShelfBook {
    const { library } = this.plugin;
    const p = library.props(e.file) ?? {};
    const pages = Number(p.pages) || 0;
    const progress = Number(p.progress) || 0;
    return {
      file: e.file,
      title: String(p.title ?? e.file.basename),
      author: [p.authors].flat().filter(Boolean).join(", "),
      cover: library.coverSrc(e.file),
      pages,
      read: p.status === "finished" ? 1 : pages ? Math.min(1, progress / pages) : 0,
      status: String(p.status ?? ""),
    };
  }

  private header(count: number, spines: boolean): void {
    const head = this.root.createDiv("raf-head");
    head.createDiv({ cls: "raf-total", text: count === 1 ? "1 book" : `${count} books` });
    const button = (icon: string, label: string, run: () => void, cls = "") => {
      const b = head.createEl("button", { cls: `clickable-icon ${cls}`, attr: { "aria-label": label } });
      setIcon(b, icon);
      b.addEventListener("click", run);
    };
    button(spines ? "image" : "library", spines ? "Show covers" : "Show spines", () => {
      this.config.set("look", spines ? "covers" : "spines");
      this.onDataUpdated();
    });
    button("search", "Add by name", () => this.plugin.openSearch());
    button("scan-barcode", "Scan a barcode", () => this.plugin.openScanner(), "raf-main");
  }

  private empty(): void {
    const box = this.root.createDiv("raf-welcome");
    box.createDiv({ cls: "raf-welcome-title", text: "Your shelf is empty" });
    box.createEl("p", { text: "Scan the barcode on the back of a book, or find one by name." });
    const scan = box.createEl("button", { cls: "mod-cta", text: "Scan a book" });
    scan.addEventListener("click", () => this.plugin.openScanner());
    const search = box.createEl("button", { text: "Find by name" });
    search.addEventListener("click", () => this.plugin.openSearch());
  }

  private item(row: HTMLElement, b: ShelfBook, cls: string): HTMLElement {
    const el = row.createEl("a", { cls: `raf-item ${cls}`, href: b.file.path, attr: { "aria-label": b.author ? `${b.title}\n${b.author}` : b.title } });
    el.setCssProps({ "--raf-cloth": CLOTH[hue(b.title) % CLOTH.length] });
    el.addEventListener("click", (e) => {
      e.preventDefault();
      void this.plugin.openBook(b.file, Keymap.isModEvent(e));
    });
    el.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      const menu = new Menu();
      for (const s of STATUSES) {
        menu.addItem((i) =>
          i.setTitle(s[0].toUpperCase() + s.slice(1)).setSection("raf").setChecked(b.status === s).onClick(() => void this.plugin.library.setStatus(b.file, s))
        );
      }
      this.app.workspace.trigger("file-menu", menu, b.file, SHELF);
      menu.showAtMouseEvent(e);
    });
    return el;
  }

  private cover(row: HTMLElement, b: ShelfBook): void {
    const el = this.item(row, b, "raf-book");
    const face = el.createDiv("raf-face");
    const title = face.createDiv({ cls: "raf-face-title", text: b.title });
    // Long words get smaller letters instead of being cut in two.
    const longest = Math.max(...b.title.split(/\s+/).map((w) => w.length));
    if (longest > 9) title.setCssProps({ "--raf-fit": String(9 / longest) });
    face.createDiv({ cls: "raf-face-author", text: b.author });
    if (b.cover) {
      const img = face.createEl("img", { attr: { alt: "", loading: "lazy", draggable: "false", referrerpolicy: "no-referrer" } });
      img.addEventListener("error", () => img.remove()); // leaves the cloth cover with the title
      img.src = b.cover;
    }
    if (b.read > 0 && b.read < 1) face.createDiv("raf-read").setCssProps({ "--raf-read": `${b.read * 100}%` });
    if (row.closest(".has-captions")) el.createDiv({ cls: "raf-caption", text: b.title });
  }

  private spine(row: HTMLElement, b: ShelfBook): void {
    const el = this.item(row, b, "raf-spine");
    // Thick books get thick spines, and no two neighbours are quite the same height.
    el.setCssProps({
      "--raf-width": `${Math.round(Math.max(24, Math.min(58, 18 + (b.pages || 220) / 14)))}px`,
      "--raf-tall": String(0.84 + (hue(b.title + b.author) % 17) / 100),
    });
    el.createSpan({ cls: "raf-spine-title", text: b.title });
    if (b.title.length < 16) el.createSpan({ cls: "raf-spine-author", text: b.author.split(",")[0].split(" ").pop() ?? "" });
    if (b.read > 0 && b.read < 1) el.createDiv("raf-read").setCssProps({ "--raf-read": `${b.read * 100}%` });
  }
}
