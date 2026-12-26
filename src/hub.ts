import { ItemView, setIcon, WorkspaceLeaf } from "obsidian";
import { toIsbn13, withCode } from "./book";
import { LabelEditor } from "./label-editor";
import { Label, labelText } from "./labels";
import type RafPlugin from "./main";
import { SHARED, type Scan } from "./sync";
import { locale, t } from "./words";

export const HUB = "raf-hub";

const ICON: Record<Scan["state"], string> = { busy: "loader", added: "check", exists: "copy-check", missing: "circle-help", failed: "triangle-alert" };
const wordFor = (state: Scan["state"]): string => ({ busy: t("Looking it up…"), added: t("Added"), exists: t("Duplicate: was here already"), missing: t("No source knows it"), failed: t("Couldn't look it up") })[state];

/** Live overview of every scanner: what each one scanned last, what it writes on it, and what went wrong. */
export class HubView extends ItemView {
  private editors = new Map<string, LabelEditor>();
  private cards = new Map<string, HTMLElement>();
  private stats!: HTMLElement;
  private grid!: HTMLElement;
  private trouble!: HTMLElement;
  private queued = false;
  private pressed = false;

  constructor(leaf: WorkspaceLeaf, private plugin: RafPlugin) {
    super(leaf);
  }
  getViewType(): string {
    return HUB;
  }
  getDisplayText(): string {
    return t("Scan hub");
  }
  getIcon(): string {
    return "scan-barcode";
  }

  async onOpen(): Promise<void> {
    const { sync } = this.plugin;
    const el = this.contentEl;
    el.empty();
    el.addClass("raf-hub");
    const head = el.createDiv("raf-hub-head");
    this.stats = head.createDiv("raf-hub-stats");
    const buttons = head.createDiv("raf-hub-buttons");
    const button = (text: string, run: () => void, cls = "") => buttons.createEl("button", { text, cls }).addEventListener("click", run);
    button(t("Open the scanners"), () => sync.askForScanner(), "mod-cta");
    button(t("Connect a scanner"), () => sync.open());
    button(t("Scan here"), () => this.plugin.openScanner());

    const all = el.createDiv("raf-hub-all");
    all.createDiv({ cls: "raf-hub-title", text: t("On every scanner") });
    all.createDiv({ cls: "raf-hub-hint", text: t("Written on everything that is scanned. Each scanner can also have its own, changed here or on the device.") });
    this.editor(SHARED, all);
    this.trouble = el.createDiv("raf-hub-trouble");
    this.grid = el.createDiv("raf-hub-grid");
    // A button that is drawn again while it is pressed wouldn't react.
    this.registerDomEvent(el, "pointerdown", () => (this.pressed = true));
    const up = () => window.setTimeout(() => {
      this.pressed = false;
      this.later();
    }, 50);
    this.registerDomEvent(el.ownerDocument, "pointerup", up);
    this.registerDomEvent(el.ownerDocument, "pointercancel", up);
    this.registerEvent(sync.on("change", () => this.later()));
    this.draw();
  }

  async onClose(): Promise<void> {
    this.editors.clear();
    this.cards.clear();
  }

  /** A burst of scans draws once. */
  private later(): void {
    if (this.queued) return;
    this.queued = true;
    window.setTimeout(() => {
      this.queued = false;
      if (this.contentEl.isConnected && !this.pressed) this.draw();
    }, 50);
  }

  /** The devices to show: connected ones, and any that scanned something. */
  private scanners(): string[] {
    const { sync } = this.plugin;
    const ids = [...sync.ready.map((p) => p.id as string).filter((id) => id !== sync.me), ...sync.scans.map((s) => s.by)];
    return [...new Set(ids)].sort((a, b) => Number(a === sync.me) - Number(b === sync.me) || this.name(a).localeCompare(this.name(b)) || a.localeCompare(b));
  }

  private name(id: string): string {
    const { sync } = this.plugin;
    return id === sync.me ? t("This device") : (sync.names.get(id) ?? t("A device"));
  }

  private editor(id: string, parent: HTMLElement): void {
    const { sync } = this.plugin;
    const get = (): Label[] => sync.labelsOf(id).list;
    const set = (list: Label[]) => (id === SHARED ? sync.setShared(list, this.scanners()) : sync.setLabels(id, list));
    this.editors.set(id, this.addChild(new LabelEditor(parent, { get, set })));
  }

  private draw(): void {
    const { sync } = this.plugin;
    const ids = this.scanners();
    const count = (test: (s: Scan) => boolean) => sync.scans.filter(test).length;
    const wrong = sync.scans.filter((s) => s.state === "missing" || s.state === "failed");

    this.stats.empty();
    const stat = (n: number, text: string, cls = "") => {
      const box = this.stats.createDiv(`raf-stat ${cls}`);
      box.createDiv({ cls: "raf-stat-n", text: String(n) });
      box.createDiv({ cls: "raf-stat-text", text });
    };
    stat(sync.ready.filter((p) => p.id !== sync.me).length, t("connected"));
    stat(sync.scans.length, t("scanned"));
    stat(count((s) => s.state === "added"), t("added"));
    stat(count((s) => s.state === "busy"), t("in progress"));
    stat(wrong.length, t("need you"), wrong.length ? "is-wrong" : "");

    this.contentEl.toggleClass("is-empty", !ids.length);
    this.drawTrouble(wrong);
    for (const [id, card] of this.cards) {
      if (ids.includes(id)) continue;
      card.remove();
      const editor = this.editors.get(id);
      if (editor) this.removeChild(editor);
      this.editors.delete(id);
      this.cards.delete(id);
    }
    this.grid.querySelector(".raf-hub-none")?.remove();
    if (!ids.length) {
      const none = this.grid.createDiv("raf-hub-none");
      none.createDiv({ cls: "raf-welcome-title", text: t("No scanner yet") });
      none.createEl("p", { text: t("Connect one or more phones with LAN Link, then open their scanners from here.") });
    }
    for (const id of ids) this.drawCard(id);
    this.editors.forEach((e) => e.update());
  }

  private drawCard(id: string): void {
    const { sync } = this.plugin;
    let card = this.cards.get(id);
    if (!card) {
      card = this.grid.createDiv("raf-hub-card");
      card.createDiv("raf-hub-card-head");
      card.createDiv("raf-hub-into");
      this.editor(id, card);
      card.createDiv("raf-hub-list");
      this.cards.set(id, card);
    }
    const [head, list] = [card.querySelector<HTMLElement>(".raf-hub-card-head"), card.querySelector<HTMLElement>(".raf-hub-list")];
    if (!head || !list) return;
    const peer = sync.ready.find((p) => p.id === id);
    const scans = sync.scans.filter((s) => s.by === id);
    head.empty();
    head.createSpan({ cls: `raf-dot${peer || id === sync.me ? " is-on" : ""}` });
    head.createSpan({ cls: "raf-hub-name", text: this.name(id) });
    head.createSpan({ cls: "raf-hub-count", text: peer || id === sync.me ? t`${scans.length} scanned` : t`${scans.length} scanned · away` });
    if (peer) {
      const b = head.createEl("button", { cls: "clickable-icon", attr: { "aria-label": t`Open the scanner on ${peer.name}` } });
      setIcon(b, "scan-barcode");
      b.addEventListener("click", () => sync.askForScanner([peer]));
    }
    this.pickLibrary(card.querySelector<HTMLElement>(".raf-hub-into"), id);
    list.empty();
    if (!scans.length) list.createDiv({ cls: "raf-hub-hint", text: t("Nothing scanned yet.") });
    for (const s of scans.slice(0, 8)) this.drawScan(list, s);
  }

  /** The library that a scanner's scans go to. It is only drawn again when it changed, so that it can stay open. */
  private pickLibrary(el: HTMLElement | null, id: string): void {
    const { libraries, library, sync } = this.plugin;
    if (!el) return;
    const mine = id === sync.me;
    const now = mine ? library.id : sync.libraryFor(id);
    const state = libraries.length > 1 ? JSON.stringify([now, libraries.map((l) => [l.id, l.name])]) : "";
    if (el.dataset.state === state) return;
    el.dataset.state = state;
    el.empty();
    if (!state) return;
    el.createSpan({ cls: "raf-label-name", text: t("Add to") });
    const select = el.createEl("select", { cls: "dropdown", attr: { "aria-label": t`Library for ${this.name(id)}` } });
    for (const l of libraries) select.createEl("option", { value: l.id, text: l.name });
    select.value = now;
    select.addEventListener("change", () => (mine ? this.plugin.choose(select.value) : sync.setLibraryFor(id, select.value)));
  }

  private drawScan(list: HTMLElement, s: Scan): HTMLElement {
    const inventory = this.plugin.libraryById(s.lib)?.inventory;
    const row = list.createDiv(`raf-hub-scan is-${s.state}`);
    setIcon(row.createSpan("raf-hub-icon"), ICON[s.state]);
    const text = row.createDiv("raf-hub-scan-text");
    text.createDiv({ cls: "raf-hub-scan-title", text: s.title ?? s.code });
    text.createDiv({ cls: "raf-hub-hint", text: [s.copies !== undefined ? (inventory ? t`Now ${s.copies} in stock` : t`Duplicate: now ${s.copies} copies`) : wordFor(s.state), this.plugin.libraries.length > 1 ? this.plugin.libraryById(s.lib)?.name : "", labelText(s.labels)].filter(Boolean).join(" · ") });
    row.createSpan({ cls: "raf-hub-hint", text: new Date(s.at).toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit", second: "2-digit" }) });
    const file = s.path ? this.app.vault.getFileByPath(s.path) : null;
    if (file) {
      row.addClass("is-link");
      row.addEventListener("click", () => void this.plugin.openBook(file, "tab"));
      if (s.state === "exists" && s.copies === undefined) {
        const more = row.createEl("button", { text: t("Add copy"), attr: { "aria-label": t("Count this as another copy") } });
        more.addEventListener("click", (e) => {
          e.stopPropagation();
          more.disabled = true;
          void this.plugin.libraryOf(file).addCopy(file, 1, s.labels).then((n) => {
            s.copies = n;
            this.plugin.sync.trigger("change");
          });
        });
      } else if (s.copies && !inventory) {
        row.createEl("button", { text: t("Tag copy"), attr: { "aria-label": t("Say what sets this copy apart") } }).addEventListener("click", (e) => {
          e.stopPropagation();
          this.plugin.openPurchases(file);
        });
      }
    }
    return row;
  }

  private drawTrouble(wrong: Scan[]): void {
    const { sync } = this.plugin;
    const el = this.trouble;
    el.empty();
    for (const { name } of sync.silent) el.createDiv({ cls: "raf-hub-warn", text: t`${name} is connected, but Raf isn't answering there. Turn it on or update it.` });
    if (!wrong.length) return;
    const head = el.createDiv("raf-hub-card-head");
    head.createSpan({ cls: "raf-hub-title", text: t("These need you") });
    const failed = wrong.filter((s) => s.state === "failed");
    if (failed.length > 1) head.createEl("button", { text: t`Try ${failed.length} again` }).addEventListener("click", () => [...failed].reverse().forEach((s) => this.retry(s)));
    for (const s of wrong.slice(0, 50)) {
      const row = this.drawScan(el, s);
      row.querySelector(".raf-hub-scan-text .raf-hub-hint")?.prepend(`${this.name(s.by)} · `);
      const buttons = row.createDiv("raf-hub-fix");
      const button = (text: string, run: () => void) => buttons.createEl("button", { text }).addEventListener("click", run);
      button(t("Try again"), () => this.retry(s));
      button(t("Search by name"), () => {
        this.plugin.choose(s.lib);
        this.plugin.openSearch("", s.code);
      });
      button(t("Add it yourself"), () => {
        this.plugin.choose(s.lib);
        this.plugin.openForm(withCode({ source: "", kind: toIsbn13(s.code) ? "book" : "movie" }, s.code));
      });
      button(t("Dismiss"), () => {
        sync.scans.remove(s);
        sync.trigger("change");
      });
    }
  }

  private retry(s: Scan): void {
    void this.plugin.sync.add(s.by, s.code, s.labels, { scan: s });
  }
}
