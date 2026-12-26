import { FuzzySuggestModal, Modal, Notice, Platform, setIcon, Setting, TFile } from "obsidian";
import { shrink } from "./decode";
import {
  build, choose, columnLabel, columnsOf, defaultPlan, Entry, Filter, Format, formatInfo, FORMATS, needsCovers, needsText, NOTE, Op, OPS, Plan, SavedPlan, TEXT, usualColumns,
} from "./export";
import { localSeparator, Separator } from "./files/csv";
import { byLife, KIND, KINDS } from "./kinds";
import type { Library } from "./library";
import { libraryPicker } from "./library-modal";
import type RafPlugin from "./main";
import { TRACKING } from "./order";
import { safeName } from "./sync-core";
import { today } from "./template";
import { t } from "./words";

const copy = (p: Plan): Plan => JSON.parse(JSON.stringify(p)) as Plan;

interface Done {
  file: TFile;
  count: number;
  /** Covers that only exist on the web, so they aren't in the file. */
  missing: number;
}

/** Makes the file and puts it in the Exports folder. `entries` were chosen already. */
async function run(library: Library, plan: Plan, entries: Entry[], title: string): Promise<Done> {
  let missing = 0;
  const text = needsText(plan);
  const covers = needsCovers(plan);
  const full: Entry[] = [];
  for (const e of entries) {
    const entry = { ...e };
    if (text) Object.assign(entry, await library.textOf(e.path));
    if (covers) {
      const cover = await library.coverData(e.path);
      // A web page has all of its pictures inside, and shows them small.
      if (cover && plan.format === "html") {
        const small = await shrink(new Blob([cover.data as Uint8Array<ArrayBuffer>]), 240).catch(() => null);
        entry.cover = small ? { path: "cover.jpg", data: new Uint8Array(await small.arrayBuffer()) } : cover;
      } else if (cover) entry.cover = cover;
      else if (e.props.cover) missing++;
    }
    full.push(entry);
  }
  const { data, extension } = build(plan, full, title);
  const file = await library.saveExport(title, extension, data);
  return { file, count: entries.length, missing };
}

const things = (n: number): string => t`${n} item${n === 1 ? "" : "s"}`;
const titleFor = (plan: Plan, library: Library, name?: string): string => safeName(`${name ?? (plan.kinds.length === 1 ? t(KIND[plan.kinds[0]].many) : library.name)} ${today()}`);

/** Chooses what to export and how. `shown` is what the shelf shows at the moment. */
export class ExportModal extends Modal {
  private plan: Plan;
  private entries: Entry[];
  /** Notes whose text was read, for a filter that searches it. */
  private texts: Promise<void> | null = null;
  private onlyShown: boolean;
  private picking = false;
  private left = new Set<string>();
  private search = "";
  private saved: string | undefined;
  private name = "";
  private total!: HTMLElement;
  private library: Library;
  private go!: HTMLButtonElement;
  private body!: HTMLElement;
  private list: HTMLElement | null = null;

  constructor(private plugin: RafPlugin, private shown?: TFile[]) {
    super(plugin.app);
    this.plan = defaultPlan(localSeparator());
    this.library = plugin.library;
    this.entries = this.library.entries();
    this.onlyShown = !!shown && shown.length < this.entries.length;
  }

  onOpen(): void {
    this.modalEl.addClass("raf-export");
    this.setTitle(t("Export"));
    libraryPicker(this.contentEl, this.plugin, () => {
      this.close();
      new ExportModal(this.plugin).open();
    });
    this.body = this.contentEl.createDiv();
    const foot = this.contentEl.createDiv("raf-export-foot");
    this.total = foot.createDiv("raf-total");
    this.go = foot.createEl("button", { cls: "mod-cta", text: t("Export") });
    this.go.addEventListener("click", () => void this.export());
    this.draw();
  }

  onClose(): void {
    this.contentEl.empty();
  }

  /** Everything that the shelf and the types leave, which the other choices are about. */
  private get pool(): Entry[] {
    const shown = this.onlyShown ? new Set(this.shown?.map((f) => f.path)) : null;
    return this.entries.filter((e) => this.plan.kinds.includes(e.kind) && (!shown || shown.has(e.path)));
  }
  private get matching(): Entry[] {
    return choose(this.pool, this.plan);
  }
  private get chosen(): Entry[] {
    return this.picking ? this.matching.filter((e) => !this.left.has(e.path)) : this.matching;
  }

  private count(): void {
    const n = this.chosen.length;
    this.total.setText(things(n));
    this.go.disabled = !n;
    this.drawList();
  }

  private pills<T extends string>(el: HTMLElement, options: [id: T, label: string][], on: (id: T) => boolean, press: (id: T) => void): void {
    const box = el.createDiv("raf-pills");
    for (const [id, label] of options) {
      const b = box.createEl("button", { cls: "raf-pill", text: label, type: "button", attr: { "aria-pressed": String(on(id)) } });
      b.addEventListener("click", () => {
        press(id);
        this.draw();
      });
    }
  }

  private draw(): void {
    const { body: el, plan } = this;
    const scroll = this.contentEl.scrollTop;
    el.empty();
    const all = columnsOf(this.pool).filter((c) => !this.library.inventory || !TRACKING.includes(c));
    const heading = (text: string, about = "") => {
      const h = el.createDiv("raf-export-head");
      h.createSpan({ text });
      if (about) h.createSpan({ cls: "raf-export-about", text: about });
      return h;
    };

    const { exports } = this.plugin.settings;
    if (exports.length) {
      const h = heading(t("Saved"));
      if (this.saved) {
        const b = h.createEl("button", { cls: "clickable-icon", type: "button", attr: { "aria-label": t`Forget ${this.saved}` } });
        setIcon(b, "trash-2");
        b.addEventListener("click", () => {
          void this.plugin.save({ exports: exports.filter((x) => x.name !== this.saved) });
          this.saved = undefined;
          this.draw();
        });
      }
      this.pills(el, exports.map((x) => [x.name, x.name]), (n) => n === this.saved, (n) => {
        const found = exports.find((x) => x.name === n);
        if (found) this.plan = copy(found.plan);
        this.saved = n;
      });
    }

    // What
    heading(t("What"));
    this.pills(el, KINDS.map((k) => [k, `${t(KIND[k].many)} ${this.entries.filter((e) => e.kind === k).length}`]), (k) => plan.kinds.includes(k), (k) => {
      // With all of them on, tapping one means only that one.
      plan.kinds = plan.kinds.length === KINDS.length ? [k] : KINDS.filter((x) => (x === k) !== plan.kinds.includes(x));
      plan.statuses = plan.statuses.filter((s) => this.statuses().includes(s));
    });
    if (this.shown && this.shown.length < this.entries.length) {
      new Setting(el).setName(t`Only what the shelf shows (${this.shown.length})`).addToggle((t) =>
        t.setValue(this.onlyShown).onChange((v) => {
          this.onlyShown = v;
          this.draw();
        })
      );
    }
    const statuses = this.statuses();
    if (statuses.length > 1 || plan.statuses.length) {
      heading(t("Status"), plan.statuses.length ? "" : t("All"));
      this.pills(el, statuses.map((s) => [s, t(s) || t("No status")]), (s) => plan.statuses.includes(s), (s) => (plan.statuses = toggled(plan.statuses, s)));
    }
    heading(t("Only if"));
    plan.filters.forEach((f) => this.filter(el, f, all));
    const more = el.createEl("button", { cls: "raf-export-more", text: plan.filters.length ? t("And only if…") : t("Add a condition"), type: "button" });
    more.addEventListener("click", () => {
      plan.filters.push({ prop: all.includes("genres") ? "genres" : "title", op: "contains", value: "" });
      this.draw();
    });
    new Setting(el).setName(t("Pick one by one")).addToggle((t) =>
      t.setValue(this.picking).onChange((v) => {
        this.picking = v;
        this.left.clear();
        this.draw();
      })
    );
    this.list = this.picking ? el.createDiv("raf-export-pick") : null;
    if (this.list) this.drawPicker(this.list);

    // How
    heading(t("Format"));
    this.pills(el, (Object.keys(FORMATS) as Format[]).map((f) => [f, t(FORMATS[f].name)]), (f) => f === plan.format, (f) => {
      const before = formatInfo(plan.format).only;
      const { only } = formatInfo(f);
      plan.format = f;
      if (only) [plan.kinds, plan.statuses] = [[only.kind], [...only.statuses]];
      else if (before && plan.kinds.join() === before.kind && plan.statuses.join() === before.statuses.join()) [plan.kinds, plan.statuses] = [[...KINDS], []];
    });
    const info = formatInfo(plan.format);
    el.createDiv({ cls: "raf-export-about", text: info.about });
    if (plan.format === "csv") {
      new Setting(el).setName(t("Between columns")).setDesc(t("Excel opens semicolons well in Turkish, and commas in English.")).addDropdown((d) =>
        d.addOptions({ ",": t("Comma"), ";": t("Semicolon"), "\t": t("Tab") }).setValue(plan.separator).onChange((v) => (plan.separator = v as Separator))
      );
    }
    if (!info.fixed) {
      new Setting(el).setName(t("Covers")).setDesc(info.holdsCovers ? t("Inside the file.") : t("In a zip together with the file.")).addToggle((t) => t.setValue(plan.covers).onChange((v) => (plan.covers = v)));

      const columns = plan.columns ?? usualColumns(all);
      const h = heading(t("Details"), t("In the order you tap them."));
      const link = (text: string, set: string[] | null) =>
        h.createEl("a", { text }).addEventListener("click", () => {
          plan.columns = set;
          this.draw();
        });
      link(t("All"), null);
      link(t("None||of them"), ["title"]);
      // Those of a saved export that nothing has right now stay visible, so they can be turned off.
      const options = [...columns, ...all.filter((c) => !columns.includes(c))];
      this.pills(el, options.map((c) => [c, c === NOTE ? t("Note name") : c === TEXT ? t("Text of the note") : columnLabel(c)]), (c) => columns.includes(c), (c) => {
        const now = toggled(columns, c);
        if (now.length) plan.columns = now;
      });
    }
    new Setting(el)
      .setName(t("Sort by"))
      .addDropdown((d) => {
        for (const c of new Set([...all.filter((c) => c !== TEXT), plan.sort])) d.addOption(c, columnLabel(c));
        d.setValue(plan.sort).onChange((v) => {
          plan.sort = v;
          this.count();
        });
      })
      .addExtraButton((b) => {
        const show = () => b.setIcon(plan.down ? "arrow-down-wide-narrow" : "arrow-up-narrow-wide").setTooltip(plan.down ? t("High to low") : t("Low to high"));
        show().onClick(() => {
          plan.down = !plan.down;
          show();
          this.count();
        });
      });
    new Setting(el).setName(t("File name")).addText((t) => t.setPlaceholder(titleFor(plan, this.library, this.saved)).setValue(this.name).onChange((v) => (this.name = v)));
    let save = this.saved ?? "";
    new Setting(el)
      .setName(t("Save these choices"))
      .setDesc(t("To run them again later, also with the command “Run a saved export”."))
      .addText((x) => x.setPlaceholder(t("Such as Unread books")).setValue(save).onChange((v) => (save = v.trim())))
      .addButton((b) =>
        b.setButtonText(t("Save")).onClick(async () => {
          if (!save) return void new Notice(t("Give it a name first."));
          const item: SavedPlan = { name: save, plan: copy(plan) };
          const at = exports.findIndex((x) => x.name === save);
          await this.plugin.save({ exports: at < 0 ? [...exports, item] : exports.map((x, i) => (i === at ? item : x)) });
          this.saved = save;
          new Notice(t`Saved “${save}”`);
          this.draw();
        })
      );
    this.contentEl.scrollTop = scroll;
    this.count();
    if (plan.filters.some((f) => f.prop === TEXT)) void this.readTexts();
  }

  private statuses(): string[] {
    if (this.library.inventory) return [];
    return [...new Set(this.pool.map((e) => String(e.props.status ?? "")))].sort((a, b) => Number(!a) - Number(!b) || byLife(a, b) || a.localeCompare(b));
  }

  private filter(el: HTMLElement, f: Filter, all: string[]): void {
    const row = el.createDiv("raf-export-filter");
    const select = (options: [string, string][], value: string, set: (v: string) => void) => {
      const s = row.createEl("select", { cls: "dropdown" });
      for (const [id, text] of options) s.createEl("option", { value: id, text });
      s.value = value;
      s.addEventListener("change", () => {
        set(s.value);
        this.draw();
      });
    };
    select([...new Set([...all, f.prop])].map((c) => [c, columnLabel(c)]), f.prop, (v) => (f.prop = v));
    select(Object.entries(OPS).map(([op, name]) => [op, t(name)]), f.op, (v) => (f.op = v as Op));
    if (f.op !== "filled" && f.op !== "empty") {
      const input = row.createEl("input", { type: "text", value: f.value, attr: { "aria-label": t("Value") } });
      input.addEventListener("input", () => {
        f.value = input.value;
        this.count();
      });
    }
    const x = row.createEl("button", { cls: "clickable-icon", type: "button", attr: { "aria-label": t("Remove this condition") } });
    setIcon(x, "x");
    x.addEventListener("click", () => {
      this.plan.filters = this.plan.filters.filter((o) => o !== f);
      this.draw();
    });
  }

  private readTexts(): Promise<void> {
    return (this.texts ??= (async () => {
      for (const e of this.entries) Object.assign(e, await this.library.textOf(e.path));
      this.count();
    })());
  }

  private drawPicker(box: HTMLElement): void {
    const top = box.createDiv("raf-export-pick-top");
    const input = top.createEl("input", { type: "search", placeholder: t("Find…"), value: this.search });
    input.addEventListener("input", () => {
      this.search = input.value;
      this.drawList();
    });
    const set = (text: string, on: boolean) =>
      top.createEl("button", { text, type: "button" }).addEventListener("click", () => {
        for (const e of this.found()) {
          if (on) this.left.delete(e.path);
          else this.left.add(e.path);
        }
        this.count();
      });
    set(t("All"), true);
    set(t("None||of them"), false);
    box.createDiv("raf-export-rows");
  }

  private found(): Entry[] {
    const want = this.search.trim().toLocaleLowerCase();
    return this.matching.filter((e) => !want || `${e.name} ${String(e.props.title)} ${String(e.props[KIND[e.kind].creator])}`.toLocaleLowerCase().includes(want));
  }

  private drawList(): void {
    const rows = this.list?.querySelector<HTMLElement>(".raf-export-rows");
    if (!rows) return;
    const top = rows.scrollTop;
    rows.empty();
    const found = this.found();
    for (const e of found.slice(0, 300)) {
      const row = rows.createEl("label");
      const box = row.createEl("input", { type: "checkbox" });
      box.checked = !this.left.has(e.path);
      box.addEventListener("change", () => {
        if (box.checked) this.left.delete(e.path);
        else this.left.add(e.path);
        const n = this.chosen.length;
        this.total.setText(things(n));
        this.go.disabled = !n;
      });
      row.createSpan({ text: String(e.props.title ?? e.name) });
      row.createSpan({ cls: "raf-export-about", text: [e.props[KIND[e.kind].creator]].flat().filter(Boolean).join(", ") });
    }
    if (found.length > 300) rows.createDiv({ cls: "raf-export-about", text: t`And ${found.length - 300} more. Search to see them.` });
    if (!found.length) rows.createDiv({ cls: "raf-export-about", text: t("Nothing fits.") });
    rows.scrollTop = top;
  }

  private async export(): Promise<void> {
    this.go.disabled = true;
    this.go.setText(t("Exporting…"));
    try {
      if (this.plan.filters.some((f) => f.prop === TEXT)) await this.readTexts();
      const done = await run(this.library, this.plan, this.chosen, this.name.trim() ? safeName(this.name) : titleFor(this.plan, this.library, this.saved));
      this.close();
      new DoneModal(this.plugin, done).open();
    } catch (e) {
      console.error("Raf: the export failed", e);
      new Notice(t`Couldn't export it: ${(e as Error).message}`);
      this.go.disabled = false;
      this.go.setText(t("Export"));
    }
  }
}

const toggled = <T>(list: T[], x: T): T[] => (list.includes(x) ? list.filter((y) => y !== x) : [...list, x]);

/** Opening other apps isn't in Obsidian's documentation, so these may be missing. */
interface AppExtras {
  openWithDefaultApp?(path: string): void;
  showInFolder?(path: string): void;
}

class DoneModal extends Modal {
  constructor(private plugin: RafPlugin, private done: Done) {
    super(plugin.app);
  }

  onOpen(): void {
    const { file, count, missing } = this.done;
    const app = this.app as unknown as AppExtras;
    this.setTitle(t`Exported ${things(count)}`);
    this.contentEl.createEl("p", { cls: "raf-export-path", text: file.path });
    if (missing) this.contentEl.createEl("p", { cls: "raf-export-about", text: t`${missing} cover${missing > 1 ? "s are" : " is"} not in it, because only a link to the web is saved.` });
    const foot = new Setting(this.contentEl);
    foot.settingEl.addClass("raf-export-done");
    if (Platform.isDesktopApp && app.showInFolder) foot.addButton((b) => b.setButtonText(t("Show in folder")).onClick(() => app.showInFolder?.(file.path)));
    if (Platform.isMobile && navigator.canShare) {
      void this.app.vault.readBinary(file).then((data) => {
        const share = { files: [new File([data], file.name)] };
        if (navigator.canShare(share)) foot.addButton((b) => b.setButtonText(t("Share")).onClick(() => void navigator.share(share).catch(() => undefined)));
      });
    }
    if (file.extension === "md") foot.addButton((b) => b.setButtonText(t("Open")).setCta().onClick(() => this.leave(() => void this.app.workspace.getLeaf("tab").openFile(file))));
    else if (app.openWithDefaultApp) foot.addButton((b) => b.setButtonText(t("Open")).setCta().onClick(() => app.openWithDefaultApp?.(file.path)));
  }

  private leave(then: () => void): void {
    this.close();
    then();
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

/** Runs a saved export right away. */
export class SavedExportModal extends FuzzySuggestModal<SavedPlan> {
  constructor(private plugin: RafPlugin) {
    super(plugin.app);
    this.setPlaceholder(t("Which export?"));
  }
  getItems(): SavedPlan[] {
    return this.plugin.settings.exports;
  }
  getItemText(item: SavedPlan): string {
    return item.name;
  }
  onChooseItem({ name, plan }: SavedPlan): void {
    void (async () => {
      const entries = this.plugin.library.entries();
      if (plan.filters.some((f) => f.prop === TEXT)) for (const e of entries) Object.assign(e, await this.plugin.library.textOf(e.path));
      const chosen = choose(entries, plan);
      if (!chosen.length) return void new Notice(t`Nothing in your library fits “${name}” now.`);
      new DoneModal(this.plugin, await run(this.plugin.library, plan, chosen, titleFor(plan, this.plugin.library, name))).open();
    })().catch((e) => {
      console.error("Raf: the export failed", e);
      new Notice(t`Couldn't export it: ${(e as Error).message}`);
    });
  }
}
