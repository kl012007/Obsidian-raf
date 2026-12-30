import { Modal, Notice, setIcon, Setting, TFile } from "obsidian";
import { fold } from "./book";
import { columnsOf, columnLabel, NOTE, TEXT } from "./export";
import { Clash, ImportSheet, Incoming, openFile, Opened, TARGETS, toItems } from "./import";
import { codeFor, type ImportTemplate, ONLY_TEMPLATES } from "./import-template";
import { KIND, KINDS } from "./kinds";
import { bookId, type BringResult } from "./library";
import { libraryPicker } from "./library-modal";
import type RafPlugin from "./main";
import { small, t } from "./words";

const KEEP = "keep:";
const count = (n: number): string => t`${n} item${n === 1 ? "" : "s"}`;

/** Brings in a list from a file: another app's, a spreadsheet, a database, or notes from another vault. */
export class ImportModal extends Modal {
  private opened: Opened | null = null;
  private name = "";
  private how: Clash = "fill";
  private lookUp = true;
  /** For the file of a shop, read with the template that has this code. */
  private special = false;
  private code = "";
  private template: ImportTemplate | null = null;
  private download = false;
  private stopped = false;
  private running = false;
  /** Whose list of columns is open. */
  private unfolded = new Set<ImportSheet>();

  constructor(private plugin: RafPlugin) {
    super(plugin.app);
  }

  onOpen(): void {
    this.modalEl.addClass("raf-export");
    const last = (this.app.loadLocalStorage("raf-import") ?? {}) as { special?: unknown; code?: unknown; download?: unknown; fileOnly?: unknown };
    this.special = last.special === true;
    this.code = typeof last.code === "string" ? last.code : "";
    this.download = last.download === true;
    this.lookUp = last.fileOnly !== true;
    this.setTitle(t("Import"));
    this.start();
  }

  onClose(): void {
    this.stopped = true;
    this.contentEl.empty();
  }

  // Choosing a file

  private remember(): void {
    this.app.saveLocalStorage("raf-import", { special: this.special, code: this.code, download: this.download, fileOnly: !this.lookUp });
  }

  /** The switch for files that need a template, with its code and a way to get more of them. */
  private specials(el: HTMLElement): void {
    new Setting(el).setName(t("Special CSV")).setDesc(t("For the file of a shop, which Raf reads with a template.")).addToggle((s) => s.setValue(this.special).onChange((v) => {
      this.special = v;
      this.remember();
      box.toggle(v);
    }));
    const box = el.createDiv("raf-import-special");
    box.toggle(this.special);
    new Setting(box).setName(t("Code")).setDesc(t("Of the template, such as nadir for Nadir Kitap. If this is empty, the file is imported as usual.")).addText((s) => s.setPlaceholder("nadir").setValue(this.code).onChange((v) => {
      this.code = v.trim();
      this.remember();
    }));
    const input = box.createEl("input", { type: "file", attr: { accept: ".json,.md,.txt" } });
    input.hide();
    const known = new Setting(box).setName(t("Templates")).addButton((b) => b.setButtonText(t("Import a template")).onClick(() => input.click()));
    const list = async () => {
      const { all, broken } = await this.plugin.library.readImportTemplates();
      known.setDesc([all.map((x) => `${x.code} (${x.name})`).join(", "), ...broken.map((x) => `${x.name}: ${x.why}`)].join(" · "));
    };
    input.addEventListener("change", () => {
      const file = input.files?.[0];
      input.value = "";
      if (!file) return;
      void file.text().then((text) => this.plugin.library.saveImportTemplate(text)).then((x) => {
        this.code = x.code;
        this.remember();
        new Notice(t`Imported the template “${x.name}”. Its code is ${x.code}.`);
        this.start();
      }).catch((e: Error) => new Notice(e.message, 10_000));
    });
    void list();
  }

  private start(): void {
    const el = this.contentEl;
    el.empty();
    libraryPicker(el, this.plugin, () => this.start(), t("Import into"));
    el.createEl("p", { text: t("Bring in a list of books, movies or music. Nothing is changed until you have seen what is in it.") });
    this.specials(el);
    const input = el.createEl("input", { type: "file" });
    input.hide();
    input.addEventListener("change", () => {
      const file = input.files?.[0];
      input.value = "";
      if (file) void file.arrayBuffer().then((data) => void this.load(file.name, new Uint8Array(data)));
    });
    const button = el.createEl("button", { cls: "mod-cta raf-import-choose" });
    setIcon(button.createSpan(), "folder-open");
    button.createSpan({ text: t("Choose a file") });
    button.addEventListener("click", () => input.click());
    el.createDiv({ cls: "raf-export-about", text: t("Excel (.xlsx), CSV, SQLite, JSON, or a zip with notes. Files from Goodreads, StoryGraph, Letterboxd, IMDb, Discogs and LibraryThing work as they are, and so does everything Raf exports, except web pages and Markdown tables.") });
    el.createDiv("raf-export-head").createSpan({ text: t("Or paste a list") });
    const paste = el.createEl("textarea", { cls: "raf-import-paste", placeholder: t("One ISBN, barcode or title on each line, or cells copied from a spreadsheet") });
    const foot = el.createDiv("raf-export-foot");
    foot.createDiv("raf-total");
    foot.createEl("button", { text: t("Next") }).addEventListener("click", () => {
      if (paste.value.trim()) void this.load(t("Pasted.txt"), new TextEncoder().encode(paste.value));
      else new Notice(t("Choose a file or paste a list first."));
    });
  }

  private async load(name: string, data: Uint8Array): Promise<void> {
    try {
      this.template = null;
      if (this.special && this.code) {
        const { all, broken } = await this.plugin.library.readImportTemplates();
        this.template = all.find((x) => x.code === codeFor(this.code)) ?? null;
        const wrong = broken.find((x) => codeFor(x.name) === codeFor(this.code));
        if (wrong && !this.template) throw new Error(`${wrong.name}: ${wrong.why}`);
        if (!this.template) throw new Error(t`There is no template with the code “${this.code}”. There are: ${all.map((x) => x.code).join(", ")}`);
      }
      const known = columnsOf(this.plugin.library.entries()).filter((c) => c !== NOTE && c !== TEXT);
      this.opened = openFile(name, data, known, this.template ?? undefined);
      if (!this.opened.sheets.length) throw new Error(t("There is nothing in this file that Raf can use."));
      this.name = name;
      this.draw();
    } catch (e) {
      console.error("Raf: could not open", name, e);
      new Notice((e as Error).message || t("This file can't be read."));
    }
  }

  // What is in it

  private items(): { items: Incoming[]; bad: number } {
    const all = (this.opened?.sheets ?? []).filter((s) => s.on).map((s) => toItems(s, this.opened?.from ?? null, this.opened?.pictures));
    const currency = this.plugin.library.currency;
    const other = !!this.template?.currency && !!currency && this.template.currency !== currency;
    const items = all.flatMap((a) => a.items).map((i): Incoming => {
      if (!i.offer) return i;
      const { sellPrice, ...rest } = i.props;
      return { ...i, download: this.download, props: other ? rest : { ...rest, ...(sellPrice !== undefined ? { sellPrice } : {}) } };
    });
    return { items, bad: all.reduce((n, a) => n + a.bad, 0) };
  }

  private draw(): void {
    const { opened } = this;
    if (!opened) return;
    const el = this.contentEl;
    const scroll = Math.max(this.modalEl.scrollTop, el.scrollTop);
    el.empty();
    el.createEl("p", { text: opened.from ? t`This is from ${opened.from}.` : this.name });

    libraryPicker(el, this.plugin, () => this.draw(), t("Import into"));
    for (const sheet of opened.sheets) this.sheet(el, sheet, opened.sheets.length > 1);

    const { items, bad } = this.items();
    const { library } = this.plugin;
    const here = items.filter((i) => library.findIncoming(i)).length;
    const codes = items.filter((i) => i.code).length;
    const twice = codes - new Set(items.map((i) => i.code).filter(Boolean)).size;
    if (this.template) this.offers(el, items, here);
    else if (here || twice) {
      new Setting(el).setName(here ? t`${here} ${here === 1 ? "is" : "are"} in your library already` : t`${twice} ${twice === 1 ? "code is" : "codes are"} in the file more than once`).setDesc(t("What you wrote in a note stays in every case.")).addDropdown((d) =>
        d.addOptions({ fill: t("Fill in what's missing"), update: t("Let the file win"), skip: t("Leave them alone"), copy: t("Count another copy") }).setValue(this.how).onChange((v) => (this.how = v as Clash))
      );
    }
    if (codes && !this.template) {
      this.fileOnly(el, t`For the ${count(codes)} with an ISBN or barcode. The file's own details count first. This can take a few seconds for each.`, items);
    }
    if (bad) el.createEl("p", { cls: "raf-import-warning", text: t`${bad} ${bad === 1 ? "ISBN was" : "ISBNs were"} shortened by a spreadsheet, such as 9.78E+12, and can't be read. Those are imported by title only.` });

    const foot = el.createDiv("raf-export-foot");
    foot.createDiv({ cls: "raf-total", text: count(items.length) });
    foot.createEl("button", { text: t("Back") }).addEventListener("click", () => this.start());
    const go = foot.createEl("button", { cls: "mod-cta", text: t("Import") });
    go.disabled = !items.length;
    go.addEventListener("click", () => void this.run(items));
    this.modalEl.scrollTop = el.scrollTop = scroll;
  }

  /** Whether Raf may search the web, or takes only what the file says. A list of nothing but codes needs the web. */
  private fileOnly(el: HTMLElement, searching: string, items: Incoming[]): void {
    if (!items.some((i) => i.props.title)) return;
    const untitled = items.filter((i) => !i.props.title).length;
    const set = new Setting(el).setName(t("Only use the file"));
    const say = () => void set.setDesc(this.lookUp
      ? `${t("Off: Raf searches the web for missing details.")} ${searching}`
      : [t("On: Raf doesn't search the web and adds only what the file says."), untitled && t`${untitled} without a title can't be added this way.`].filter(Boolean).join(" "));
    say();
    set.addToggle((s) => s.setValue(!this.lookUp).onChange((v) => {
      this.lookUp = !v;
      this.remember();
      say();
    }));
  }

  /** What only a shop's list needs. */
  private offers(el: HTMLElement, items: Incoming[], here: number): void {
    const { library } = this.plugin;
    const warn = (text: string) => el.createEl("p", { cls: "raf-import-warning", text });
    if (!library.inventory) warn(t("This library isn't an inventory, so prices and stock aren't shown and nothing goes to the old stock. Turn on Inventory in Raf's settings first."));
    const wants = this.template?.currency;
    if (wants && library.currency && wants !== library.currency) warn(t`Prices in this file are in ${wants}, but this inventory uses ${library.currency}. They are left out.`);
    const books = new Map<string, number>();
    for (const { props, kind } of items) {
      const key = `${fold(String(props.title))}|${fold([props[KIND[kind].creator]].flat().join(" "))}`;
      books.set(key, (books.get(key) ?? 0) + 1);
    }
    const several = [...books.values()].filter((n) => n > 1).length;
    const gone = items.filter((i) => i.offer?.stock === 0).length;
    const facts = [gone && t`${gone} not available, for the old stock`, several && t`${several} listed more than once, each kept by itself`].filter(Boolean);
    if (facts.length) el.createEl("p", { cls: "raf-export-about", text: facts.join(" · ") });
    if (here) {
      new Setting(el).setName(here === 1 ? t("1 is in your library already") : t`${here} are in your library already`).setDesc(t("Price and stock always follow the file. What you wrote in a note stays.")).addDropdown((d) =>
        d.addOptions({ fill: t("Fill in what's missing"), update: t("Let the file win"), skip: t("Only price and stock") }).setValue(this.how === "copy" ? "fill" : this.how).onChange((v) => (this.how = v as Clash))
      );
    }
    this.fileOnly(el, t("For what is new. Raf only takes a book with the same title and author, and an ISBN only from the same publisher and year. This can take a few seconds for each."), items);
    new Setting(el).setName(t("Download the pictures")).setDesc(t("Saves them in the vault, so they work offline and after the listing is gone. Otherwise they are links to the shop's site.")).addToggle((s) => s.setValue(this.download).onChange((v) => {
      this.download = v;
      this.remember();
      this.draw();
    }));
  }

  private sheet(el: HTMLElement, sheet: ImportSheet, several: boolean): void {
    if (several) {
      new Setting(el).setName(sheet.name || t("Table")).setDesc(t`${sheet.rows.length} row${sheet.rows.length === 1 ? "" : "s"}`).setClass("raf-import-sheet").addToggle((t) =>
        t.setValue(sheet.on).onChange((v) => {
          sheet.on = v;
          this.draw();
        })
      );
      if (!sheet.on) return;
    }
    const { items } = toItems(sheet, this.opened?.from ?? null, this.opened?.pictures);
    if (!sheet.fields.includes("type") && !sheet.template) {
      const pills = el.createDiv("raf-pills");
      for (const k of KINDS) {
        const b = pills.createEl("button", { cls: "raf-pill", type: "button", text: t(KIND[k].many), attr: { "aria-pressed": String(sheet.kind === k) } });
        b.addEventListener("click", () => {
          sheet.kind = k;
          this.draw();
        });
      }
    }
    const list = el.createDiv("raf-import-preview");
    for (const { kind, props, code, picture } of items.slice(0, 3)) {
      const row = list.createDiv();
      row.createDiv({ text: String(props.title ?? code) });
      const facts = [[props[KIND[kind].creator]].flat().join(", "), props.year, props.title ? code : "", props.status, props.sellPrice === undefined ? "" : String(props.sellPrice), typeof props.received === "number" ? t`${props.received} in stock` : "", props.rating ? t`${String(props.rating)} of 5` : "", picture ? t("with cover") : ""];
      row.createDiv({ cls: "raf-export-about", text: facts.filter(Boolean).join(" · ") });
    }
    if (items.length > 3) list.createDiv({ cls: "raf-export-about", text: t`And ${items.length - 3} more` });
    if (!items.length) list.createDiv({ cls: "raf-import-warning", text: t("Choose which column has the title or the ISBN.") });

    const more = el.createEl("details", { cls: "raf-import-columns" });
    more.open = !items.length || this.unfolded.has(sheet);
    more.addEventListener("toggle", () => (more.open ? this.unfolded.add(sheet) : this.unfolded.delete(sheet)));
    const used = sheet.fields.filter(Boolean).length;
    more.createEl("summary", { text: t`Columns: ${used} of ${sheet.columns.length} used` });
    sheet.columns.forEach((name, i) => {
      const sample = sheet.rows.find((r) => r[i] !== null && r[i] !== undefined && r[i] !== "")?.[i];
      const own = sheet.fields[i].startsWith(KEEP) ? sheet.fields[i] : `${KEEP}${this.propName(name)}`;
      const row = new Setting(more).setName(name).addDropdown((d) => {
        d.addOption("", t("Leave out"));
        d.addOption(own, t`Keep as “${columnLabel(own.slice(KEEP.length))}”`);
        d.addOptions(Object.fromEntries(Object.entries({ ...TARGETS, ...(sheet.template ? ONLY_TEMPLATES : {}) }).map(([k, name]) => [k, t(name)]))).setValue(sheet.fields[i]).onChange((v) => {
          sheet.fields[i] = v;
          this.draw();
        });
      });
      const text = sample instanceof Uint8Array ? "(picture)" : typeof sample === "object" ? JSON.stringify(sample) : String(sample ?? "");
      if (text) row.setDesc(text.length > 60 ? `${text.slice(0, 60)}…` : text);
    });
  }

  /** A name that properties can have. */
  private propName(column: string): string {
    return column.replace(/[^\p{L}\p{N} _-]+/gu, " ").replace(/\s+/g, " ").trim().slice(0, 40) || "other";
  }

  // Bringing it in

  private async run(items: Incoming[]): Promise<void> {
    // Opening something else meanwhile must not change where the rest goes.
    const { library } = this.plugin;
    if (this.running) return;
    this.running = true;
    const el = this.contentEl;
    el.empty();
    this.setTitle(t("Importing…"));
    const bar = el.createEl("progress", { cls: "raf-import-bar" });
    bar.max = items.length;
    const line = el.createDiv({ cls: "raf-export-about" });
    const foot = el.createDiv("raf-export-foot");
    const total = foot.createDiv({ cls: "raf-total" });
    foot.createEl("button", { text: t("Stop") }).addEventListener("click", () => (this.stopped = true));
    this.stopped = false;

    const done: { item: Incoming; result: BringResult }[] = [];
    // The same thing twice in a file goes to one worker, so that the first one is there when the second comes.
    const groups = new Map<string, Incoming[]>();
    for (const i of items) {
      const key = (i.offer ? bookId({ ...i.props, type: i.kind }) : i.code) ?? `${i.kind}|${fold(String(i.props.title))}`;
      groups.set(key, [...(groups.get(key) ?? []), i]);
    }
    const queue = [...groups.values()];
    const worker = async () => {
      for (let group = queue.shift(); group && !this.stopped; group = queue.shift()) {
        for (const [n, item] of group.entries()) {
          if (this.stopped) break;
          line.setText(String(item.props.title ?? item.code));
          const result = await library.bring(item, n && !(this.how === "copy" && this.opened?.from !== "Letterboxd") ? "fill" : this.how, this.lookUp || !items.some((i) => i.props.title)).catch((e): BringResult => {
            console.error("Raf: could not import", item.props.title ?? item.code, e);
            return { state: "failed", title: String(item.props.title ?? item.code) };
          });
          done.push({ item, result });
          bar.value = done.length;
          total.setText(t`${done.length} of ${items.length}`);
          // Leaves the phone some time to draw.
          if (done.length % 10 === 0) await new Promise((r) => window.setTimeout(r, 0));
        }
      }
    };
    await Promise.all([1, 2, 3, 4].map(worker));
    this.running = false;
    this.result(items, done);
  }

  private result(items: Incoming[], done: { item: Incoming; result: BringResult }[]): void {
    const of = (state: BringResult["state"]) => done.filter((d) => d.result.state === state);
    const added = of("added");
    const files = added.flatMap((d) => (d.result.file ? [d.result.file] : []));
    const lines = [
      t`Added ${added.length}`,
      of("changed").length && t`Completed ${of("changed").length} that you had already`,
      of("same").length && t`Left ${of("same").length} as they were`,
      of("added").filter((d) => d.result.found).length && t`Found more details for ${of("added").filter((d) => d.result.found).length}`,
      done.filter((d) => d.result.old).length && t`${done.filter((d) => d.result.old).length} not available, in the old stock`,
      done.length < items.length && t`Stopped before ${items.length - done.length} more`,
    ].filter(Boolean) as string[];
    // Closed while it was still going.
    if (!this.contentEl.isConnected) return void new Notice(t`Import: ${small(lines.join(", "))}.`);
    const el = this.contentEl;
    el.empty();
    this.setTitle(t("Imported"));
    for (const l of lines) el.createDiv({ text: l });
    const sold = done.filter((d) => d.result.sold);
    if (sold.length) {
      el.createEl("p", { cls: "raf-import-warning", text: t("Sold in Raf since this list was made, so the stock stays as it is. Take them off the shop's site if they are still there:") });
      for (const { result } of sold.slice(0, 50)) el.createDiv({ text: result.title });
    }
    const missing = [...of("missing"), ...of("failed")];
    if (missing.length) {
      el.createDiv("raf-export-head").createSpan({ text: t`${missing.length} didn't work` });
      const list = el.createDiv("raf-export-rows raf-import-missing");
      for (const { item, result } of missing.slice(0, 200)) {
        const row = list.createDiv();
        row.createSpan({ text: result.title });
        row.createSpan({ cls: "raf-export-about", text: result.state === "missing" ? t("No source knows this one") : t("Couldn't look it up") });
        const b = row.createEl("button", { cls: "clickable-icon", attr: { "aria-label": t("Add it yourself") } });
        setIcon(b, "pencil");
        b.addEventListener("click", () => this.plugin.openForm({ source: "", kind: item.kind, title: String(item.props.title ?? "") || undefined, ...(item.kind === "book" ? { isbn: item.code ?? undefined } : { barcode: item.code ?? undefined }) }));
      }
    }
    const foot = el.createDiv("raf-export-foot");
    foot.createDiv("raf-total");
    if (missing.length) foot.createEl("button", { text: t("Try those again") }).addEventListener("click", () => {
      this.stopped = false;
      this.setTitle(t("Importing…"));
      void this.run(missing.map((m) => m.item));
    });
    if (files.length) {
      const undo = foot.createEl("button", { text: t("Undo") });
      undo.setAttribute("aria-label", t("Moves the added notes to the trash"));
      undo.addEventListener("click", () => void this.undo(files, undo));
    }
    foot.createEl("button", { cls: "mod-cta", text: t("Open library") }).addEventListener("click", () => {
      this.close();
      void this.plugin.openLibrary();
    });
  }

  /** Takes back what was added. What was only completed stays. */
  private async undo(files: TFile[], button: HTMLButtonElement): Promise<void> {
    button.disabled = true;
    let n = 0;
    for (const f of files) {
      if (this.app.vault.getFileByPath(f.path) !== f) continue;
      await this.app.fileManager.trashFile(f);
      n++;
    }
    new Notice(t`Moved ${n} note${n === 1 ? "" : "s"} to the trash`);
    this.close();
  }
}
