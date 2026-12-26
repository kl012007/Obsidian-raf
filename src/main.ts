import { FuzzySuggestModal, Notice, PaneType, Plugin, TFile } from "obsidian";
import { BookCard } from "./card";
import { bookId, Library } from "./library";
import type { LookupOptions } from "./lookup";
import { ScanModal } from "./scanner";
import { SearchModal } from "./search";
import { RafSettingTab } from "./settings";
import { RafSettings, readSettings } from "./settings-data";
import { SHELF, ShelfView } from "./shelf";
import { ScanResult, Sync } from "./sync";

export default class RafPlugin extends Plugin {
  settings!: RafSettings;
  library!: Library;
  sync!: Sync;
  private scanner: ScanModal | null = null;

  async onload(): Promise<void> {
    this.settings = readSettings(await this.loadData());
    this.library = new Library(this.app, () => this.settings, () => this.lookupOptions());
    this.sync = new Sync(this.app, this);

    const bases = this.registerBasesView(SHELF, {
      name: "Shelf",
      icon: "library",
      factory: (controller, el) => new ShelfView(controller, el, this),
      options: () => [
        { type: "dropdown", key: "look", displayName: "Show", default: "covers", options: { covers: "Covers", spines: "Spines" } },
        { type: "slider", key: "size", displayName: "Book size", default: 150, min: 90, max: 260, step: 10 },
        { type: "toggle", key: "captions", displayName: "Titles under covers", default: false },
      ],
    });
    if (!bases) new Notice("Raf needs the Bases core plugin. Turn it on in Settings → Core plugins, then reload.");

    this.registerMarkdownCodeBlockProcessor("raf", (source, el, ctx) => {
      const file = this.app.vault.getFileByPath(ctx.sourcePath);
      if (file) ctx.addChild(new BookCard(el, source, file, this));
    });

    this.addRibbonIcon("library", "Open your library", () => void this.openLibrary());
    this.addCommand({ id: "open", name: "Open library", callback: () => void this.openLibrary() });
    this.addCommand({ id: "scan", name: "Scan a barcode", callback: () => this.openScanner() });
    this.addCommand({ id: "add", name: "Add a book by name or ISBN", callback: () => this.openSearch() });
    this.addCommand({ id: "scan-remote", name: "Scan with the connected phone", callback: () => this.sync.askForScanner() });
    this.addCommand({ id: "sync", name: "Sync books now", callback: () => this.sync.syncNow() });
    this.addBookCommand("refresh", "Fill in this book's missing details", (file) => void this.refresh(file));
    this.addBookCommand("template", "Add a template to this book", (file) =>
      new TemplateModal(this, (name) => void this.library.useTemplate(file, name)).open()
    );
    this.tidy();
    this.register(() => document.body.removeClass("raf-tidy-pages"));
    this.addSettingTab(new RafSettingTab(this.app, this));

    this.app.workspace.onLayoutReady(() => {
      this.sync.attach();
      const { vault, metadataCache } = this.app;
      this.registerEvent(metadataCache.on("changed", (file) => {
        if (!this.library.owns(file)) return;
        this.library.changed();
        this.sync.bookChanged(file);
      }));
      this.registerEvent(metadataCache.on("deleted", (file, before) => {
        if (!this.library.owns(file)) return;
        this.library.changed();
        const id = bookId(before?.frontmatter);
        if (id && !this.library.books().has(id)) this.sync.bookDeleted(id);
      }));
      this.registerEvent(vault.on("rename", () => this.library.changed()));
    });
    // "lan-link:ready" is LAN Link's own event, so it isn't in Obsidian's types.
    this.registerEvent((this.app.workspace.on as (name: string, cb: () => void) => ReturnType<typeof this.app.workspace.on>)("lan-link:ready", () => this.sync.attach()));
  }

  onunload(): void {
    this.scanner?.close();
    this.sync.flush();
    this.sync.detach();
  }

  async save(change: Partial<RafSettings>): Promise<void> {
    Object.assign(this.settings, change);
    if (change.folder) this.library.changed();
    this.tidy();
    await this.saveData(this.settings);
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

  private addBookCommand(id: string, name: string, run: (file: TFile) => void): void {
    this.addCommand({
      id,
      name,
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        if (!file || !this.library.owns(file) || !bookId(this.library.props(file))) return false;
        if (!checking) run(file);
        return true;
      },
    });
  }

  async openLibrary(): Promise<void> {
    await this.library.setUp();
    const file = this.app.vault.getFileByPath(this.library.basePath);
    if (!file) return;
    const open = this.app.workspace.getLeavesOfType("bases").find((l) => (l.view as { file?: TFile }).file === file);
    if (open) await this.app.workspace.revealLeaf(open);
    else await this.app.workspace.getLeaf(this.app.workspace.getActiveFile() ? "tab" : false).openFile(file);
  }

  async openBook(file: TFile, where: PaneType | boolean = false): Promise<void> {
    // Reading view shows the book card; editing is one tap away.
    await this.app.workspace.getLeaf(where).openFile(file, { state: { mode: "preview" } });
  }

  /** Only one at a time: the camera can't be shared. */
  openScanner(): void {
    this.scanner?.close();
    this.scanner = new ScanModal(this);
    this.scanner.open();
  }

  openSearch(query = "", isbn?: string): void {
    new SearchModal(this, query, isbn).open();
  }

  /** Adds a scanned book here, or on the other device if that was chosen. */
  scanned(isbn: string): Promise<ScanResult> {
    return this.sync.sendsScans ? this.sync.scan(isbn) : this.library.addIsbn(isbn);
  }

  private async refresh(file: TFile): Promise<void> {
    const busy = new Notice("Looking the book up…", 0);
    try {
      const n = await this.library.refresh(file);
      new Notice(n ? `Filled in ${n} detail${n > 1 ? "s" : ""}` : "Nothing was missing that a source knows");
    } catch (e) {
      new Notice((e as Error).message);
    } finally {
      busy.hide();
    }
  }
}

class TemplateModal extends FuzzySuggestModal<string> {
  constructor(private plugin: RafPlugin, private done: (name: string) => void) {
    super(plugin.app);
    this.setPlaceholder("Adds the template's missing sections. Nothing you wrote is changed.");
  }
  getItems(): string[] {
    return this.plugin.library.templateNames();
  }
  getItemText(name: string): string {
    return name;
  }
  onChooseItem(name: string): void {
    this.done(name);
  }
}
