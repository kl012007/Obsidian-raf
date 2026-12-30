import { BasesView, FileView, Keymap, Menu, Platform, QueryController, setIcon, TFile } from "obsidian";
import { draw, hue, Item, itemOf, shapeClasses } from "./item";
import { byLife, isPrint, Kind, KIND, KINDS, toKind } from "./kinds";
import type { Library } from "./library";
import type RafPlugin from "./main";
import { Peek, playOpening } from "./opening";
import { capital, locale, t } from "./words";

export const SHELF = "raf-shelf";

/** The library as shelves. It is a Bases view, so filters, sorting and grouping are Obsidian's own. */
export class ShelfView extends BasesView {
  type = SHELF;
  private root: HTMLElement;
  private drawn = "";
  private peek: Peek | null = null;
  private timer = 0;
  private library: Library;

  constructor(controller: QueryController, parent: HTMLElement, private plugin: RafPlugin) {
    super(controller);
    this.library = plugin.library;
    this.registerEvent(plugin.sync.on("change", () => this.data && this.root.isConnected && this.names !== this.drawnNames && this.onDataUpdated()));
    this.root = parent.createDiv("raf-shelf");
    // A cover can arrive from the other device after its note did.
    this.registerEvent(plugin.sync.on("language", () => {
      this.drawn = "";
      if (this.data) this.onDataUpdated();
    }));
    this.registerEvent(this.app.vault.on("create", () => {
      window.clearTimeout(this.timer);
      this.timer = window.setTimeout(() => this.data && this.root.isConnected && this.onDataUpdated(), 400);
    }));
  }

  onunload(): void {
    window.clearTimeout(this.timer);
    this.peek?.close();
    this.root.remove();
  }

  private drawnNames = "";
  private get names(): string {
    return JSON.stringify(this.plugin.libraries.map((l) => [l.name, l.use]));
  }

  /** The library that this shelf belongs to, by the file it is in, or else by what is on it. */
  private own(): Library {
    let base: TFile | null = null;
    this.app.workspace.iterateAllLeaves((leaf) => {
      if (leaf.view instanceof FileView && leaf.view.containerEl.contains(this.root)) base = leaf.view.file;
    });
    const first = this.data.groupedData.flatMap((g) => g.entries)[0]?.file;
    const { libraries, library } = this.plugin;
    return libraries.find((l) => base && l.contains(base)) ?? libraries.find((l) => first && l.contains(first)) ?? library;
  }

  onDataUpdated(): void {
    this.library = this.own();
    this.drawnNames = this.names;
    const spines = this.config.get("look") === "spines";
    const size = Number(this.config.get("size")) || 150;
    const captions = this.config.get("captions") === true;
    // What was sold out has a view of its own.
    const old = this.config.get("old") === true;
    let groups = this.data.groupedData.map((g) => ({
      name: g.hasKey() ? String(g.key) : "",
      items: g.entries.filter((e) => old || !this.library.inventory || !this.library.isOld(e.file)).map((e) => itemOf(this.plugin.libraryOf(e.file), e.file)),
    }));
    // Status groups follow the life of a book instead of the alphabet.
    if (groups.some((g) => KINDS.some((k) => KIND[k].statuses.includes(g.name)))) groups.sort((a, b) => byLife(a.name, b.name));
    // An inventory has none, also if its shelf was made before it became one.
    if (this.library.inventory && groups.every((g) => !g.name || g.name === "null" || KINDS.some((k) => KIND[k].statuses.includes(g.name)))) groups = [{ name: "", items: groups.flatMap((g) => g.items) }];
    else if (groups.every((g) => toKind(g.name))) groups.sort((a, b) => KINDS.indexOf(a.name as Kind) - KINDS.indexOf(b.name as Kind));

    const now = JSON.stringify([this.names, this.library.use, this.library.id, this.library.folder, spines, size, captions, groups.map((g) => [g.name, g.items.map((b) => ({ ...b, file: b.file.path }))])]);
    if (now === this.drawn) return; // Typing in a note updates the data without changing the shelf.
    this.drawn = now;

    const top = this.root.scrollTop;
    this.peek?.close();
    this.root.empty();
    this.root.setCssProps({ "--raf-chosen": `${size}px` });
    this.root.lang = locale(); // or i becomes I in capitals
    this.root.toggleClass("is-spines", spines);
    this.root.toggleClass("has-captions", captions && !spines);
    const all = groups.flatMap((g) => g.items);
    this.header(all, spines);
    if (!all.length) this.empty();
    for (const { name, items } of groups) {
      if (!items.length) continue;
      const section = this.root.createDiv("raf-section");
      if (name) {
        const kind = toKind(name);
        const h = section.createDiv("raf-section-head");
        h.createSpan({ text: kind ? t(KIND[kind].many) : name === "null" ? t("No status") : t(name) });
        h.createSpan({ cls: "raf-count", text: String(items.length) });
      }
      const row = section.createDiv("raf-row");
      const shapes = new Set(items.map((i) => shapeClasses(i).join(" ")));
      if (shapes.size === 1) row.addClasses(shapeClasses(items[0]));
      else row.addClass("is-mixed");
      for (const i of items) {
        if (spines) this.spine(row, i);
        else this.front(row, i, captions);
      }
    }
    this.root.scrollTop = top;
  }

  private header(all: Item[], spines: boolean): void {
    const head = this.root.createDiv("raf-head");
    const totals = KINDS.map((k) => {
      const n = all.filter((i) => i.kind === k).length;
      return n && `${n} ${t((n === 1 ? KIND[k].one : k === "music" ? "Albums" : KIND[k].many).toLowerCase())}`;
    });
    const total = head.createDiv("raf-total");
    if (this.plugin.libraries.length > 1) {
      const name = total.createEl("button", { cls: "clickable-icon raf-switch", attr: { "aria-label": t("Open another library") } });
      name.createSpan({ text: this.library.name });
      setIcon(name.createSpan(), "chevrons-up-down");
      name.addEventListener("click", (e) => {
        const menu = new Menu();
        for (const l of this.plugin.libraries) menu.addItem((m) => m.setTitle(l.name).setChecked(l === this.library).onClick(() => void this.plugin.openLibrary(l)));
        menu.addSeparator();
        menu.addItem((m) => m.setTitle(t("New library")).setIcon("plus").onClick(() => this.plugin.newLibrary()));
        menu.showAtMouseEvent(e);
      });
    }
    const { inventory } = this.library;
    if (inventory && all.length) totals.push(t`${all.reduce((n, i) => n + Math.max(0, i.stock ?? 0), 0)} in stock`);
    total.createSpan({ text: totals.filter(Boolean).join(" · ") });
    const button = (icon: string, label: string, run: (e: MouseEvent) => void, cls = "") => {
      const b = head.createEl("button", { cls: `clickable-icon ${cls}`, attr: { "aria-label": label } });
      setIcon(b, icon);
      b.addEventListener("click", (e) => {
        this.plugin.choose(this.library.id);
        run(e);
      });
    };
    button(spines ? "image" : "library", spines ? t("Show covers") : t("Show spines"), () => {
      this.config.set("look", spines ? "covers" : "spines");
      this.onDataUpdated();
    });
    button("arrow-down-up", t("Import or export"), (e) => {
      const menu = new Menu();
      menu.addItem((m) => m.setTitle(t("Import a list")).setIcon("download").onClick(() => this.plugin.openImport()));
      menu.addItem((m) => m.setTitle(t("Export")).setIcon("upload").onClick(() => this.plugin.openExport(all.map((i) => i.file))));
      if (inventory && Platform.isPhone) menu.addItem((m) => m.setTitle(t("Scan hub")).setIcon("radio-tower").onClick(() => void this.plugin.openHub()));
      menu.showAtMouseEvent(e);
    });
    if (inventory) {
      button("receipt", t("Orders"), () => void this.plugin.openOrders());
      button("shopping-cart", t("New order"), () => this.plugin.openOrder());
    }
    // A phone has room for seven, and the hub is mostly for a bigger screen.
    const tight = inventory && Platform.isPhone;
    if (!tight) button("radio-tower", t("Scan hub"), () => void this.plugin.openHub());
    button("search", t("Search your library"), () => this.plugin.openFind());
    button("plus", t("Add by name"), () => this.plugin.openSearch());
    button("scan-barcode", t("Scan a barcode"), () => this.plugin.openScanner(), "raf-main");
  }

  private empty(): void {
    const here = (run: () => void) => () => {
      this.plugin.choose(this.library.id);
      run();
    };
    const box = this.root.createDiv("raf-welcome");
    const [stray] = this.plugin.strays();
    if (stray && !this.library.entries().length) {
      const { folder, count } = stray;
      box.createDiv({ cls: "raf-welcome-title", text: t`${count} item${count === 1 ? " is" : "s are"} in another folder` });
      box.createEl("p", { text: t`They are safe in “${folder}”, but this library looks in “${this.library.folder}”.` });
      const back = box.createEl("button", { cls: "mod-cta", text: t("Show them again") });
      back.addEventListener("click", () => {
        back.disabled = true;
        void this.plugin.useFolder(this.library, folder);
      });
      return;
    }
    const { inventory } = this.library;
    box.createDiv({ cls: "raf-welcome-title", text: inventory ? t("Nothing in stock yet") : t("Nothing on this shelf yet") });
    box.createEl("p", { text: inventory ? t("Scan the barcode of everything you want to sell. Each scan counts one more. Anything without a barcode is found by name.") : t("Scan the barcode on the back of a book, film or album. Anything without one, such as an old book or a series, is found by name.") });
    const scan = box.createEl("button", { cls: "mod-cta", text: t("Scan a barcode") });
    scan.addEventListener("click", here(() => this.plugin.openScanner()));
    const search = box.createEl("button", { text: t("Find by name") });
    search.addEventListener("click", here(() => this.plugin.openSearch()));
    const list = box.createEl("button", { text: t("Import a list") });
    list.addEventListener("click", here(() => this.plugin.openImport()));
    if (inventory) return;
    const sell = box.createEl("button", { text: t("Use it to sell things") });
    sell.addEventListener("click", () => this.plugin.changeLibrary(this.library));
  }

  private item(row: HTMLElement, i: Item, cls: string): HTMLElement {
    const el = row.createEl("a", { cls: `raf-item ${cls}`, href: i.file.path, attr: { "aria-label": [i.title, i.by, i.lent ? t`Lent to ${i.lent}` : ""].filter(Boolean).join("\n") } });
    el.addEventListener("click", (e) => {
      e.preventDefault();
      this.press(el, i, e);
    });
    el.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      this.peek?.close();
      const menu = new Menu();
      const library = this.plugin.libraryOf(i.file);
      if (library.inventory) {
        menu.addItem((m) => m.setTitle(t("Sell")).setIcon("shopping-cart").setSection("raf").onClick(() => this.plugin.openOrder(i.file)));
        menu.addItem((m) => m.setTitle(t("Add 1 to stock")).setIcon("plus").setSection("raf-edit").onClick(() => void library.addCopy(i.file)));
      }
      for (const s of library.inventory ? [] : KIND[i.kind].statuses) {
        menu.addItem((m) =>
          m.setTitle(capital(t(s))).setSection("raf").setChecked(i.status === s).onClick(() => void this.plugin.libraryOf(i.file).setStatus(i.file, s))
        );
      }
      if (!library.inventory) menu.addItem((m) => m.setTitle(t("Add another copy")).setIcon("copy-plus").setSection("raf-edit").onClick(() => void library.addCopy(i.file)));
      if (!library.inventory) menu.addItem((m) => m.setTitle(t("Tags, price and bill of each copy")).setIcon("receipt").setSection("raf-edit").onClick(() => this.plugin.openPurchases(i.file)));
      if (!library.inventory) {
        menu.addItem((m) => m.setTitle(i.lent ? t`Lent to ${i.lent}` : t("Lend")).setIcon("user-round").setSection("raf-edit").onClick(() => this.plugin.openLend(i.file)));
        if (i.lent) menu.addItem((m) => m.setTitle(t("It's back")).setIcon("undo-2").setSection("raf-edit").onClick(() => void library.lend(i.file, null)));
      }
      menu.addItem((m) => m.setTitle(t("Link files")).setIcon("paperclip").setSection("raf-edit").onClick(() => this.plugin.openFiles(i.file)));
      menu.addItem((m) => m.setTitle(t("Edit details and cover")).setIcon("pencil").setSection("raf-edit").onClick(() => this.plugin.openForm(i.file)));
      this.app.workspace.trigger("file-menu", menu, i.file, SHELF);
      menu.showAtMouseEvent(e);
    });
    return el;
  }

  /** With the experimental opening on, the first press shows some details and the second one opens it. */
  private press(el: HTMLElement, i: Item, e: MouseEvent): void {
    const where = Keymap.isModEvent(e);
    if (where || !this.plugin.settings.opening) return void this.plugin.openBook(i.file, where);
    const open = () => {
      this.peek?.close();
      void playOpening(el, i, () => this.plugin.openBook(i.file));
    };
    if (this.peek?.on(el)) return open();
    this.peek?.close();
    this.peek = new Peek(el, i, open);
  }

  private front(row: HTMLElement, i: Item, captions: boolean): void {
    const el = this.item(row, i, "raf-front");
    draw(el, i);
    if (captions) el.createDiv({ cls: "raf-caption", text: i.title });
  }

  private spine(row: HTMLElement, i: Item): void {
    const el = this.item(row, i, "raf-spine");
    draw(el, i).remove(); // only for its colour and shape
    el.toggleClass("is-lent", !!i.lent);
    el.empty();
    const width = { book: Math.max(24, Math.min(58, 18 + (i.pages || 220) / 14)), movie: i.big ? 40 : 24, music: i.shape === "vinyl" ? 14 : i.big ? 32 : 18 }[KIND[i.kind].like];
    // No two neighbouring books are quite the same height. Cases are.
    const tall = isPrint(i.kind) ? 0.84 + (hue(i.title + i.by) % 17) / 100 : 1;
    el.setCssProps({ "--raf-width": `${Math.round(width)}px`, "--raf-tall": String(tall) });
    el.createSpan({ cls: "raf-spine-title", text: i.title });
    if (isPrint(i.kind) && i.title.length < 16) el.createSpan({ cls: "raf-spine-author", text: i.by.split(",")[0].split(" ").pop() ?? "" });
    if (i.read > 0 && i.read < 1) el.createDiv("raf-read").setCssProps({ "--raf-read": `${i.read * 100}%` });
  }
}
