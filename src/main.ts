import { FuzzySuggestModal, Notice, PaneType, Plugin, TFile } from "obsidian";
import { BookCard } from "./card";
import { BookData, toIsbn13 } from "./book";
import { ExportModal, SavedExportModal } from "./export-modal";
import { FindModal } from "./find-modal";
import { FormModal } from "./form";
import { HUB, HubView } from "./hub";
import { ImportModal } from "./import-modal";
import type { Kind } from "./kinds";
import { bookId, Library } from "./library";
import type { LookupOptions } from "./lookup";
import { ScanModal } from "./scanner";
import { SearchModal } from "./search";
import { RafSettingTab } from "./settings";
import { RafSettings, readSettings } from "./settings-data";
import { SHELF, ShelfView } from "./shelf";
import { Sync } from "./sync";

export default class RafPlugin extends Plugin {
  settings!: RafSettings;
  library!: Library;
  sync!: Sync;
  /** What was last searched for, so the search window starts there. */
  lastKind: Kind = "book";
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
        { type: "slider", key: "size", displayName: "Size", default: 150, min: 90, max: 260, step: 10 },
        { type: "toggle", key: "captions", displayName: "Titles under covers", default: false },
      ],
    });
    if (!bases) new Notice("Raf needs the Bases core plugin. Turn it on in Settings → Core plugins, then reload.");

    this.registerView(HUB, (leaf) => new HubView(leaf, this));

    this.registerMarkdownCodeBlockProcessor("raf", (source, el, ctx) => {
      const file = this.app.vault.getFileByPath(ctx.sourcePath);
      if (file) ctx.addChild(new BookCard(el, source, file, this));
    });

    this.addRibbonIcon("library", "Open your library", () => void this.openLibrary());
    this.addCommand({ id: "open", name: "Open library", callback: () => void this.openLibrary() });
    this.addCommand({ id: "find", name: "Search your library", callback: () => this.openFind() });
    this.addCommand({ id: "duplicates", name: "Show duplicates", callback: () => this.openFind(true) });
    this.addCommand({ id: "scan", name: "Scan a barcode", callback: () => this.openScanner() });
    this.addCommand({ id: "add", name: "Add a book, movie or album", callback: () => this.openSearch() });
    this.addCommand({ id: "add-by-hand", name: "Add something yourself", callback: () => this.openForm({ source: "", kind: this.lastKind }) });
    this.addCommand({ id: "scan-remote", name: "Open the scanner on connected devices", callback: () => this.sync.askForScanner() });
    this.addCommand({ id: "hub", name: "Open scan hub", callback: () => void this.openHub() });
    this.addCommand({ id: "import", name: "Import a list", callback: () => this.openImport() });
    this.addCommand({ id: "export", name: "Export the library", callback: () => this.openExport() });
    this.addCommand({
      id: "export-saved",
      name: "Run a saved export",
      checkCallback: (checking) => {
        if (!this.settings.exports.length) return false;
        if (!checking) new SavedExportModal(this).open();
        return true;
      },
    });
    this.addCommand({ id: "sync", name: "Sync now", callback: () => this.sync.syncNow() });
    this.addBookCommand("refresh", "Fill in this note's missing details", (file) => void this.refresh(file));
    this.addBookCommand("edit", "Edit this note's details and cover", (file) => this.openForm(file));
    this.addBookCommand("template", "Add a template to this note", (file) =>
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
      this.registerEvent(vault.on("rename", (file) => {
        this.library.changed();
        if (!(file instanceof TFile)) return;
        if (this.library.owns(file)) this.sync.bookChanged(file);
        else this.sync.bookLeft(file);
      }));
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
  openScanner(): void {
    this.scanner?.close();
    this.scanner = new ScanModal(this);
    this.scanner.open();
  }

  openFind(duplicates = false): void {
    new FindModal(this, duplicates).open();
  }

  /** `code` is a scanned one that no source knew. */
  openSearch(query = "", code?: string): void {
    // Only books have ISBNs, and a code that isn't one is hardly ever a book's.
    const kind = !code ? this.lastKind : toIsbn13(code) ? "book" : this.lastKind === "book" ? "movie" : this.lastKind;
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

  get hubOpen(): boolean {
    return this.app.workspace.getLeavesOfType(HUB).length > 0;
  }

  async openHub(): Promise<void> {
    const { workspace } = this.app;
    const leaf = workspace.getLeavesOfType(HUB)[0] ?? workspace.getLeaf(workspace.getActiveFile() ? "tab" : false);
    if (leaf.view.getViewType() !== HUB) await leaf.setViewState({ type: HUB, active: true });
    await workspace.revealLeaf(leaf);
  }

  /** Shows what was just added. For a scan that a hub was waiting for, the hub stays in view. */
  async added(file: TFile, code?: string): Promise<void> {
    if (code) this.sync.solve(code, file);
    if (!code || !this.hubOpen) await this.openBook(file);
  }

  private async refresh(file: TFile): Promise<void> {
    const busy = new Notice("Looking it up…", 0);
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
