import { FuzzySuggestModal, Notice, PaneType, Platform, Plugin, TFile, TFolder } from "obsidian";
import { BookCard } from "./card";
import { BookData, toIsbn13 } from "./book";
import { ExportModal, SavedExportModal } from "./export-modal";
import { FindModal } from "./find-modal";
import { FilesModal } from "./files-modal";
import { FormModal } from "./form";
import { HUB, HubView } from "./hub";
import { ImportModal } from "./import-modal";
import { isPrint, Kind, KIND, KINDS, toKind } from "./kinds";
import { checkFolder, LibraryConfig, MAIN, Offer } from "./libraries";
import { LendModal } from "./lend-modal";
import { bookId, Library } from "./library";
import { LibraryModal, SwitchModal } from "./library-modal";
import type { LookupOptions } from "./lookup";
import { OrderModal } from "./order-modal";
import { OrderCard, ORDERS, OrdersView } from "./orders";
import { PurchaseModal } from "./purchase-modal";
import { ScanModal, Selling } from "./scanner";
import { SearchModal } from "./search";
import { RafSettingTab } from "./settings";
import { RafSettings, readSettings } from "./settings-data";
import { SHELF, ShelfView } from "./shelf";
import { Sync } from "./sync";
import { type Language, speak, t } from "./words";

export default class RafPlugin extends Plugin {
  private ribbon?: HTMLElement;
  settings!: RafSettings;
  /** Everything in one library stays out of the others. The first is always there. */
  libraries: Library[] = [];
  /** The one of the first library, which also takes care of scanning. */
  sync!: Sync;
  /** By library id, the first library's included. */
  private syncs = new Map<string, Sync>();
  /** What was last searched for, so the search window starts there. */
  lastKind: Kind = "book";
  private scanner: ScanModal | null = null;
  private order: OrderModal | null = null;

  async onload(): Promise<void> {
    this.settings = readSettings(await this.loadData());
    speak(this.settings.language);
    this.arrange();

    const bases = this.registerBasesView(SHELF, {
      name: t("Shelf"),
      icon: "library",
      factory: (controller, el) => new ShelfView(controller, el, this),
      options: () => [
        { type: "dropdown", key: "look", displayName: t("Show"), default: "covers", options: { covers: t("Covers"), spines: t("Spines") } },
        { type: "slider", key: "size", displayName: t("Size"), default: 150, min: 90, max: 260, step: 10 },
        { type: "toggle", key: "captions", displayName: t("Titles under covers"), default: false },
      ],
    });
    if (!bases) new Notice(t("Raf needs the Bases core plugin. Turn it on in Settings → Core plugins, then reload."));

    this.registerView(HUB, (leaf) => new HubView(leaf, this));
    this.registerView(ORDERS, (leaf) => new OrdersView(leaf, this));

    this.registerMarkdownCodeBlockProcessor("raf", (source, el, ctx) => {
      const file = this.app.vault.getFileByPath(ctx.sourcePath);
      if (file) ctx.addChild(source.trim() === "order" ? new OrderCard(el, file, this) : new BookCard(el, source, file, this));
    });

    this.ribbon = this.addRibbonIcon("library", t("Open your library"), () => void this.openLibrary());
    this.addCommands();
    this.tidy();
    this.register(() => document.body.removeClass("raf-tidy-pages"));
    this.addSettingTab(new RafSettingTab(this.app, this));

    this.app.workspace.onLayoutReady(() => {
      for (const l of this.libraries) void l.widen().catch((e) => console.error("Raf: could not update the shelf of", l.name, e));
      this.syncs.forEach((s) => s.attach());
      const { vault, metadataCache } = this.app;
      this.registerEvent(metadataCache.on("changed", (file) => {
        const library = this.owner(file);
        if (!library) return;
        library.changed();
        this.syncs.get(library.id)?.bookChanged(file);
      }));
      this.registerEvent(metadataCache.on("deleted", (file, before) => {
        const library = this.owner(file);
        if (!library) return;
        library.changed();
        const id = bookId(before?.frontmatter);
        if (id && !library.books().has(id)) this.syncs.get(library.id)?.bookDeleted(id);
      }));
      this.registerEvent(vault.on("rename", (file, before) => {
        if (file instanceof TFolder) void this.follow(before, file.path);
        for (const library of this.libraries) {
          library.changed();
          if (!(file instanceof TFile)) continue;
          const sync = this.syncs.get(library.id);
          if (library.owns(file)) sync?.bookChanged(file);
          else sync?.bookLeft(file);
        }
      }));
      // Whatever is looked at decides where the commands work.
      this.registerEvent(this.app.workspace.on("file-open", (file) => {
        const library = file && this.libraries.find((l) => l.contains(file));
        if (library) this.choose(library.id);
      }));
    });
    // "lan-link:ready" is LAN Link's own event, so it isn't in Obsidian's types.
    this.registerEvent((this.app.workspace.on as (name: string, cb: () => void) => ReturnType<typeof this.app.workspace.on>)("lan-link:ready", () => this.syncs.forEach((s) => s.attach())));
  }

  onunload(): void {
    this.scanner?.close();
    this.order?.close();
    for (const sync of this.syncs.values()) {
      sync.flush();
      sync.detach();
    }
    for (const l of this.libraries) l.stop();
  }

  /** Under the same ids, so that hotkeys stay when the names change. */
  private addCommands(): void {
    this.addCommand({ id: "open", name: t("Open library"), callback: () => void this.openLibrary() });
    this.addCommand({
      id: "switch",
      name: t("Open another library"),
      checkCallback: (checking) => {
        if (this.libraries.length < 2) return false;
        if (!checking) new SwitchModal(this).open();
        return true;
      },
    });
    this.addCommand({ id: "new-library", name: t("New library"), callback: () => this.newLibrary() });
    this.addCommand({ id: "find", name: t("Search your library"), callback: () => this.openFind() });
    this.addCommand({ id: "duplicates", name: t("Show duplicates"), callback: () => this.openFind(true) });
    this.addCommand({ id: "scan", name: t("Scan a barcode"), callback: () => this.openScanner() });
    this.addCommand({ id: "add", name: t("Add something by name"), callback: () => this.openSearch() });
    this.addCommand({ id: "add-by-hand", name: t("Add something yourself"), callback: () => this.openForm({ source: "", kind: this.lastKind }) });
    this.addCommand({ id: "scan-remote", name: t("Open the scanner on connected devices"), callback: () => this.sync.askForScanner() });
    this.addCommand({ id: "hub", name: t("Open scan hub"), callback: () => void this.openHub() });
    const selling = (id: string, name: string, run: () => void) =>
      this.addCommand({
        id,
        name,
        checkCallback: (checking) => {
          if (!this.inventories.length) return false;
          if (!checking) run();
          return true;
        },
      });
    selling("order", t("New order"), () => this.openOrder());
    selling("orders", t("Open orders"), () => void this.openOrders());
    this.addCommand({ id: "import", name: t("Import a list"), callback: () => this.openImport() });
    this.addCommand({ id: "export", name: t("Export the library"), callback: () => this.openExport() });
    this.addCommand({
      id: "export-saved",
      name: t("Run a saved export"),
      checkCallback: (checking) => {
        if (!this.settings.exports.length) return false;
        if (!checking) new SavedExportModal(this).open();
        return true;
      },
    });
    this.addCommand({ id: "sync", name: t("Sync now"), callback: () => this.syncNow() });
    this.addBookCommand("refresh", t("Fill in this note's missing details"), (file) => void this.refresh(file));
    this.addBookCommand("edit", t("Edit this note's details and cover"), (file) => this.openForm(file));
    this.addBookCommand("purchase", t("Tags, price and bill of each copy"), (file) => this.openPurchases(file), (library) => !library.inventory);
    this.addBookCommand("lend", t("Lend this, or note that it's back"), (file) => this.openLend(file), (library) => !library.inventory);
    this.addBookCommand("sell", t("Sell this"), (file) => this.openOrder(file), (library) => library.inventory);
    this.addBookCommand("files", t("Link files to this note"), (file) => this.openFiles(file));
    this.addBookCommand("template", t("Add a template to this note"), (file) =>
      new TemplateModal(this, (name) => void this.libraryOf(file).useTemplate(file, name), this.libraryOf(file)).open()
    );
  }

  async speak(language: Language): Promise<void> {
    await this.save({ language });
    speak(language);
    this.ribbon?.setAttribute("aria-label", t("Open your library"));
    this.addCommands();
    this.sync.trigger("language");
    for (const type of [HUB, ORDERS]) {
      for (const leaf of this.app.workspace.getLeavesOfType(type)) {
        await leaf.setViewState({ type: "empty" });
        await leaf.setViewState({ type });
      }
    }
  }

  async save(change: Partial<RafSettings>): Promise<void> {
    Object.assign(this.settings, change);
    if (change.libraries) this.arrange(true);
    this.tidy();
    // Older versions, which may share this file, only know one library.
    const { folder, templates } = this.settings.libraries[0];
    await this.saveData({ ...this.settings, folder, templates });
  }

  /** Makes the libraries as the settings say. The ones that stay keep their state. */
  private arrange(running = false): void {
    const before = this.libraries;
    this.libraries = this.settings.libraries.map((l) => {
      const { id } = l;
      // Work that is still going on when it is removed ends where it began.
      let last = l;
      const config = () => (last = this.settings.libraries.find((x) => x.id === id) ?? last);
      return before.find((x) => x.id === id) ?? new Library(this.app, () => this.settings, () => this.lookupOptions(), config, id);
    });
    for (const library of this.libraries) {
      library.changed();
      if (this.syncs.has(library.id)) continue;
      const sync = new Sync(this.app, this, library);
      this.syncs.set(library.id, sync);
      if (running) sync.attach();
    }
    for (const [id, sync] of this.syncs) {
      if (this.libraryById(id)) continue;
      sync.forget();
      this.syncs.delete(id);
    }
    this.sync = this.syncs.get(MAIN) as Sync;
    if (running) this.sync.librariesChanged();
  }

  /** Changes a library. If it gets another folder, everything in it moves along. Returns how many notes moved. */
  async change(next: LibraryConfig): Promise<number> {
    const library = this.libraryById(next.id);
    const { libraries } = this.settings;
    const turned = !!libraries.find((l) => l.id === next.id)?.inventory !== !!next.inventory;
    const old = library?.folder ?? next.folder;
    const save = () => this.save({ libraries: libraries.map((l) => (l.id === next.id ? next : l)) });
    if (!library || old === next.folder) {
      await save();
      if (turned) await library?.fit();
      return 0;
    }
    checkFolder(next.folder, libraries.filter((l) => l.id !== next.id));
    // Other devices must not take a half moved library for one that lost its notes.
    const sync = this.syncs.get(next.id);
    sync?.flush();
    sync?.detach();
    try {
      await save();
      const moved = await library.moveFrom(old);
      if (turned) await library.fit();
      return moved;
    } finally {
      library.changed();
      sync?.attach();
    }
  }

  /** Moves notes that no library has into this one. */
  async gather(library: Library, folder: string): Promise<void> {
    const sync = this.syncs.get(library.id);
    sync?.flush();
    sync?.detach();
    try {
      const n = await library.moveFrom(folder);
      new Notice(t`Moved ${n} note${n === 1 ? "" : "s"} to ${library.name}`);
    } catch (e) {
      console.error("Raf: could not move everything", folder, e);
      new Notice(t`Couldn't move everything: ${(e as Error).message}`);
    } finally {
      library.changed();
      sync?.attach();
    }
  }

  /** Goes back to a folder with notes, for a library that has none. */
  async useFolder(library: Library, folder: string): Promise<void> {
    const config = this.settings.libraries.find((l) => l.id === library.id);
    try {
      if (config) await this.change({ ...config, folder });
      new Notice(t`“${library.name}” is in ${folder} now`);
    } catch (e) {
      new Notice((e as Error).message);
    }
    await this.openLibrary(library);
  }

  /** Its folder, or one around it, was renamed in Obsidian. */
  private async follow(before: string, now: string): Promise<void> {
    for (const library of this.libraries) {
      const old = library.folder;
      if (old !== before && !old.startsWith(`${before}/`)) continue;
      const folder = now + old.slice(before.length);
      await this.save({ libraries: this.settings.libraries.map((l) => (l.id === library.id ? { ...l, folder } : l)) });
      const files = this.app.vault.getFiles().filter((f) => library.contains(f));
      await library.settle(old, new Map(files.map((f) => [old + f.path.slice(folder.length), f.path])));
      library.changed();
      for (const f of files) if (library.owns(f)) this.syncs.get(library.id)?.bookChanged(f);
    }
  }

  /** Folders that look like a library but belong to none, because one was moved or removed. */
  strays(): { folder: string; count: number }[] {
    const all = new Map<string, number>();
    for (const file of this.app.vault.getMarkdownFiles()) {
      if (this.libraries.some((l) => l.contains(file))) continue;
      const kind = toKind(this.app.metadataCache.getFileCache(file)?.frontmatter?.type);
      const [, folder, shelf] = file.path.match(/^(.+)\/([^/]+)\/[^/]+$/) ?? [];
      if (kind && folder && KINDS.some((k) => KIND[k].many === shelf)) all.set(folder, (all.get(folder) ?? 0) + 1);
    }
    return [...all].map(([folder, count]) => ({ folder, count })).sort((a, b) => b.count - a.count);
  }

  /** The library in use: what was looked at or chosen last on this device. */
  get library(): Library {
    return this.libraryById(this.app.loadLocalStorage("raf-library") as string) ?? this.libraries[0];
  }
  choose(id: string): void {
    if (id === this.library.id || !this.libraryById(id)) return;
    this.app.saveLocalStorage("raf-library", id);
    this.sync.trigger("change");
  }
  libraryById(id: string): Library | undefined {
    return this.libraries.find((l) => l.id === id);
  }
  private owner(file: TFile): Library | undefined {
    return this.libraries.find((l) => l.owns(file));
  }
  libraryOf(file: TFile): Library {
    return this.owner(file) ?? this.library;
  }

  /** Opens the window with its name, folder and what it is for. */
  changeLibrary(library: Library): void {
    const config = this.settings.libraries.find((l) => l.id === library.id);
    if (config) new LibraryModal(this, config).open();
  }

  newLibrary(): void {
    new LibraryModal(this, null, () => void this.openLibrary()).open();
  }

  syncNow(): void {
    if (this.sync.ready.length) for (const sync of this.syncs.values()) sync.ready.length && sync.syncNow();
    else this.sync.syncNow(); // says what is missing
  }

  private tidy(): void {
    document.body.toggleClass("raf-tidy-pages", this.settings.tidyPages);
  }

  keyFor(id: string): string {
    const name = this.settings.keys[id];
    return (name && this.app.secretStorage.getSecret(name)) || "";
  }

  lookupOptions(): LookupOptions {
    const { sources, smartTurkish } = this.settings;
    return { sources, smartTurkish, keyFor: (id) => this.keyFor(id) };
  }

  private addBookCommand(id: string, name: string, run: (file: TFile) => void, fits: (library: Library) => boolean = () => true): void {
    this.addCommand({
      id,
      name,
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        const library = file && this.owner(file);
        if (!library || !toKind(library.props(file)?.type) || !bookId(library.props(file)) || !fits(library)) return false;
        if (!checking) run(file);
        return true;
      },
    });
  }

  async openLibrary(library = this.library): Promise<void> {
    this.choose(library.id);
    await library.setUp();
    const file = this.app.vault.getFileByPath(library.basePath);
    if (!file) return;
    const open = this.app.workspace.getLeavesOfType("bases").find((l) => l.getViewState().state?.file === file.path); // also tabs that aren't loaded yet
    if (open) await this.app.workspace.revealLeaf(open);
    else await this.app.workspace.getLeaf(this.app.workspace.getActiveFile() ? "tab" : false).openFile(file);
  }

  async openBook(file: TFile, where: PaneType | boolean = false): Promise<void> {
    // Reading view shows the book card; editing is one tap away.
    const { workspace } = this.app;
    const leaf = workspace.getLeaf(where);
    await leaf.openFile(file, { active: true, state: { mode: "preview" } });
    // From the hub it opens in another tab, which may be hidden.
    await workspace.revealLeaf(leaf);
  }

  /** Only one at a time: the camera can't be shared. */
  openScanner(selling?: Selling): void {
    this.scanner?.close();
    this.scanner = new ScanModal(this, selling);
    this.scanner.open();
  }

  /** What this device is called on its orders. LAN Link knows the name that the user gave it. */
  get deviceName(): string {
    const link = (this.app as unknown as { plugins: { plugins: Record<string, { deviceName?: unknown } | undefined> } }).plugins.plugins["lan-link"];
    if (typeof link?.deviceName === "string" && link.deviceName) return link.deviceName;
    return Platform.isTablet ? t("Tablet") : Platform.isMobile ? t("Phone") : t("Computer");
  }

  get inventories(): Library[] {
    return this.libraries.filter((l) => l.inventory);
  }

  /** A new order with this in it, or one to change. */
  openOrder(file?: TFile, library = file ? this.libraryOf(file) : this.library.inventory ? this.library : this.inventories[0]): void {
    if (!library?.inventory) return void new Notice(t("Make a library an inventory first, in Raf's settings."));
    this.choose(library.id);
    this.order?.close();
    this.order = new OrderModal(this, library, file);
    this.order.open();
  }

  /** Asked for by another device. It may have an inventory that isn't here yet. */
  takeOrders(offer: Offer, from: string): void {
    const library = this.libraryById(offer.id);
    if (library?.inventory) return this.openOrder(undefined, library);
    if (library || !offer.inventory) return;
    new Notice(t`Add “${offer.name}” to take orders for ${from}`);
    new LibraryModal(this, null, () => {
      const added = this.libraryById(offer.id);
      if (added) this.openOrder(undefined, added);
    }, offer).open();
  }

  async openOrders(): Promise<void> {
    if (!this.library.inventory && this.inventories[0]) this.choose(this.inventories[0].id);
    await this.openTab(ORDERS);
  }

  openFind(duplicates = false): void {
    new FindModal(this, duplicates).open();
  }

  /** `code` is a scanned one that no source knew. */
  openSearch(query = "", code?: string): void {
    // Only books have ISBNs, and a code that isn't one is hardly ever a book's.
    const kind = !code ? this.lastKind : toIsbn13(code) ? (isPrint(this.lastKind) ? this.lastKind : "book") : this.lastKind === "book" ? "movie" : this.lastKind;
    new SearchModal(this, query, code, kind).open();
  }

  /** `shown` is what the shelf shows, if it was opened from there. */
  openExport(shown?: TFile[]): void {
    new ExportModal(this, shown).open();
  }

  openImport(): void {
    new ImportModal(this).open();
  }

  openForm(from: TFile | BookData): void {
    new FormModal(this, from).open();
  }

  openPurchases(file: TFile): void {
    new PurchaseModal(this, file).open();
  }

  openLend(file: TFile): void {
    new LendModal(this, file).open();
  }

  openFiles(file: TFile): void {
    new FilesModal(this, file).open();
  }

  get hubOpen(): boolean {
    return this.app.workspace.getLeavesOfType(HUB).length > 0;
  }

  openHub(): Promise<void> {
    return this.openTab(HUB);
  }
  private async openTab(type: string): Promise<void> {
    const { workspace } = this.app;
    const leaf = workspace.getLeavesOfType(type)[0] ?? workspace.getLeaf(workspace.getActiveFile() ? "tab" : false);
    if (leaf.view.getViewType() !== type) await leaf.setViewState({ type, active: true });
    await workspace.revealLeaf(leaf);
  }

  /** Shows what was just added. For a scan that a hub was waiting for, the hub stays in view. */
  async added(file: TFile, code?: string): Promise<void> {
    if (code) this.sync.solve(code, file);
    if (!code || !this.hubOpen) await this.openBook(file);
  }

  private async refresh(file: TFile): Promise<void> {
    const busy = new Notice(t("Looking it up…"), 0);
    try {
      const n = await this.libraryOf(file).refresh(file);
      new Notice(n ? t`Filled in ${n} detail${n > 1 ? "s" : ""}` : t("Nothing was missing that a source knows"));
    } catch (e) {
      new Notice((e as Error).message);
    } finally {
      busy.hide();
    }
  }
}

class TemplateModal extends FuzzySuggestModal<string> {
  constructor(plugin: RafPlugin, private done: (name: string) => void, private library: Library) {
    super(plugin.app);
    this.setPlaceholder(t("Adds the template's missing sections. Nothing you wrote is changed."));
  }
  getItems(): string[] {
    return this.library.templateNames();
  }
  getItemText(name: string): string {
    return name;
  }
  onChooseItem(name: string): void {
    this.done(name);
  }
}
