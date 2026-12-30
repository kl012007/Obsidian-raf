import { App, getFrontMatterInfo, normalizePath, TAbstractFile, TFile, TFolder } from "obsidian";
import { BookData, codeOf, compact, fold, toEan13, toIsbn13 } from "./book";
import { columnLabel, type Entry } from "./export";
import { request } from "./http";
import { bodyFor, changesFor, Clash, Incoming, listingOf, type Offer, putUnder, roleOf, statusFor, TARGETS, toBook } from "./import";
import { copiesOf, isPrint, Kind, KIND, KINDS, toKind } from "./kinds";
import { ITEM, LibraryConfig, MAIN, readUse, TEMPLATES, Use } from "./libraries";
import { Label, labelProps } from "./labels";
import { type Loan, withLoans, writeLoan } from "./lending";
import { byUrl, completeHit, lookupCode, lookupName, LookupOptions, SearchHit, SourceReport } from "./lookup";
import { Order, ORDER, orderProps, readOrder, soldIn, untracked } from "./order";
import { keyFor, parseKey, Purchase, readPurchase, removeCopy, slotsOf, writePurchases } from "./purchase";
import { BUILT_IN, type ImportTemplate, readTemplate as parseTemplate } from "./import-template";
import type { RafSettings } from "./settings-data";
import { BookRecord, Props, safeName } from "./sync-core";
import { applyTemplate, itemProps, joinNote, render, splitNote, starter, STARTER_TEMPLATES, today } from "./template";
import { reachOf, parseRanges, toRanges } from "./track";
import { inLanguage, t } from "./words";

export type AddState = "added" | "exists" | "missing" | "failed";
/** What happened to one thing from a file. */
export interface BringResult {
  state: "added" | "changed" | "same" | "missing" | "failed";
  file?: TFile;
  title: string;
  /** Sold here since the list was made, so its stock wasn't put back. */
  sold?: boolean;
  /** A source knew more about it than the file. */
  found?: boolean;
  /** None left, so it is with the old stock. */
  old?: boolean;
}
export interface AddResult {
  state: AddState;
  /** How many there are now, if this was counted as another copy. */
  copies?: number;
  title?: string;
  file?: TFile;
  report?: SourceReport[];
}

interface Facts {
  id: string | null;
  title: string;
  /** Besides its id. */
  codes: string[];
  /** Where a shop has it, if it doesn't say which listing it is. */
  url: string | null;
}

/** Travels in place of a cover's path, because the other device may use another folder. */
const COVER = "raf-cover:";
const BILL = "raf-bill:";

/** What an item in an inventory is sold for, was bought for, and how many there are. */
export interface Goods {
  sell?: number;
  buy?: number;
  /** Its own rate, or the library's. */
  vat?: number;
  /** How many ever came in, and how many of them are left. */
  received: number;
  stock: number;
}

const amount = (x: unknown): number | undefined => (x !== null && x !== "" && typeof x !== "boolean" && Number.isFinite(Number(x)) ? Number(x) : undefined);
/** Until something was counted, there are as many as the library had copies. */
const receivedOf = (props: Props): number => Math.floor(amount(props.received) ?? copiesOf(props));

export function bookId(props: Props | undefined | null): string | null {
  if (props?.type === ORDER) return typeof props.bookId === "string" && props.bookId ? props.bookId : null;
  const kind = toKind(props?.type);
  if (!props || !kind) return null;
  // Two listings of one book are two things to sell, also with the same ISBN.
  const listing = listingOf(props);
  if (listing) return `l:${listing}`;
  const code = codeIn(props, kind);
  if (code) return code;
  if (typeof props.bookId === "string" && props.bookId) return props.bookId;
  return `t:${kind === "book" ? "" : `${kind}:`}${fold(String(props.title ?? ""))}|${fold(creators(props, kind)[0] ?? "")}`;
}

const codeIn = (props: Props, kind: Kind): string | null => (isPrint(kind) ? toIsbn13(props.isbn) : null) ?? toEan13(props.barcode);

export const creators = (props: Props, kind: Kind): string[] =>
  [props[KIND[kind].creator]].flat().filter((c) => typeof c === "string" || typeof c === "number").map(String);

export class Library {
  /** Book id to its note. Rebuilt when asked for after something changed. */
  private index: Map<string, TFile> | null = null;
  /** The same notes by type and title, and by barcode. */
  private titles = new Map<string, TFile[]>();
  private barcodes = new Map<string, TFile[]>();
  private urls = new Map<string, TFile>();
  /** Obsidian makes new properties when a note changes, so what was worked out from them stays true. */
  private known = new WeakMap<Props, Facts>();
  /** Notes are made one at a time: two devices or scanners can bring the same one at once. */
  private making: Promise<unknown> = Promise.resolve();
  private busy = 0;
  private line: (() => void)[] = [];
  private adding = new Map<string, Promise<AddResult>>();
  /** Notes just written, which Obsidian hasn't read the properties of yet. */
  private recent = new Map<string, { file: TFile; props: Props }>();
  /** Notes that just got another id, which Obsidian still knows by the old one. */
  private renamed = new Map<TFile, { old: string; id: string }>();
  private sold: Map<string, number> | null = null;
  private counting = 0;
  /** Work on every note after the library got another use. */
  private fitting: Promise<unknown> = Promise.resolve();

  constructor(private app: App, private settings: () => RafSettings, private lookup: () => LookupOptions, private config: () => LibraryConfig = () => settings().libraries[0], readonly id = MAIN) {}

  get name(): string {
    return this.config().name;
  }
  get syncs(): boolean {
    return this.config().sync;
  }
  get inventory(): boolean {
    return this.config().inventory === true;
  }
  get use(): Use {
    return readUse(this.config());
  }
  get currency(): string | undefined {
    return this.config().currency;
  }
  /** In percent. */
  get vat(): number | undefined {
    return this.config().vat;
  }
  get vatIncluded(): boolean {
    return this.config().vatOnTop !== true;
  }
  /** The template that new notes get. */
  templateFor(kind: Kind): string {
    const names = this.templateNames();
    const chosen = this.config().templates[kind];
    return names.includes(chosen) ? chosen : names.includes(TEMPLATES[kind]) ? TEMPLATES[kind] : names[0];
  }

  get folder(): string {
    return normalizePath(this.config().folder);
  }
  get basePath(): string {
    // The others are called like their folder, to tell their tabs apart.
    return `${this.folder}/${this.id === MAIN ? "Library" : this.folder.split("/").pop()}.base`;
  }
  private get templates(): string {
    return `${this.folder}/Templates`;
  }
  private get covers(): string {
    return `${this.folder}/Covers`;
  }
  private get bills(): string {
    return `${this.folder}/Bills`;
  }

  changed(): void {
    this.index = null;
    this.sold = null;
    if (!this.inventory) return;
    window.clearTimeout(this.counting);
    this.counting = window.setTimeout(() => void this.recount().catch((e) => console.error("Raf: could not count the stock of", this.name, e)), 600);
  }
  stop(): void {
    window.clearTimeout(this.counting);
  }

  books(): Map<string, TFile> {
    if (this.index) return this.index;
    const index = new Map<string, TFile>();
    this.titles.clear();
    this.barcodes.clear();
    this.urls.clear();
    const put = (id: string, file: TFile, facts: Facts) => {
      index.set(id, file);
      this.titles.set(facts.title, [...(this.titles.get(facts.title) ?? []), file]);
      for (const c of facts.codes) this.barcodes.set(c, [...(this.barcodes.get(c) ?? []), file]);
      if (facts.url && !this.urls.has(facts.url)) this.urls.set(facts.url, file);
    };
    for (const file of this.app.vault.getMarkdownFiles()) {
      if (!this.owns(file)) continue;
      const props = this.props(file);
      if (!props) continue;
      const facts = this.factsOf(props);
      const known = facts.id;
      const change = this.renamed.get(file);
      if (change && known !== change.old) this.renamed.delete(file);
      const id = change && known === change.old ? change.id : known;
      if (id && !index.has(id)) put(id, file, facts);
    }
    for (const [id, { file, props }] of this.recent) {
      if (this.props(file) || this.app.vault.getFileByPath(file.path) !== file) this.recent.delete(id);
      else if (!index.has(id)) put(id, file, this.factsOf(props));
    }
    return (this.index = index);
  }

  private factsOf(props: Props): Facts {
    let facts = this.known.get(props);
    if (!facts) {
      facts = { id: bookId(props), title: `${String(props.type)}|${fold(String(props.title ?? ""))}`, codes: [toEan13(props.barcode), listingOf(props) ? toIsbn13(props.isbn) : null].filter((c) => c !== null), url: !listingOf(props) && typeof props.url === "string" ? props.url : null };
      this.known.set(props, facts);
    }
    return facts;
  }

  // Selling

  /** Every order here, the latest first. */
  orders(): { file: TFile; order: Order }[] {
    const fresh = new Map([...this.recent.values()].map((r) => [r.file, r.props]));
    return [...this.books().values()]
      .flatMap((file) => {
        const order = readOrder(this.props(file) ?? fresh.get(file));
        return order ? [{ file, order }] : [];
      })
      .sort((a, b) => b.order.at - a.order.at);
  }

  /** How many of it were sold, also under a code that it had before. */
  soldOf(props: Props): number {
    this.sold ??= soldIn(this.orders().map((o) => o.order));
    const ids = new Set(listingOf(props) ? [bookId(props), ...[props.soldAs].flat()] : [bookId(props), props.bookId, toIsbn13(props.isbn), toEan13(props.barcode), ...[props.soldAs].flat()]);
    let n = 0;
    for (const id of ids) if (typeof id === "string") n += this.sold.get(id) ?? 0;
    return n;
  }

  goodsOf(props: Props): Goods {
    const received = receivedOf(props);
    // What the first copy cost, unless that was in other money.
    const { price, currency = this.currency } = readPurchase(props, 1);
    return { sell: amount(props.sellPrice), buy: amount(props.buyPrice) ?? (currency === this.currency ? price : undefined), vat: amount(props.vat) ?? this.vat, received, stock: received - this.soldOf(props) };
  }

  /** Changes what an item costs or how many there are. null removes a price, so that the library's own counts again. */
  async saveGoods(file: TFile, change: { [K in "sell" | "buy" | "vat" | "stock"]?: number | null }): Promise<void> {
    await this.app.fileManager.processFrontMatter(file, (fm: Props) => {
      for (const [k, key] of [["sell", "sellPrice"], ["buy", "buyPrice"], ["vat", "vat"]] as const) {
        if (change[k] === null) delete fm[key];
        else if (change[k] !== undefined) fm[key] = change[k];
      }
      if (typeof change.stock === "number") {
        fm.received = change.stock + this.soldOf(fm);
        fm.stock = change.stock;
      }
    });
  }

  /** `text` is a note to write in a new one. */
  async saveOrder(order: Order, file?: TFile, text = ""): Promise<TFile> {
    if (file) {
      await this.app.fileManager.processFrontMatter(file, (fm: Props) => {
        const next = orderProps(order, fm);
        for (const k of Object.keys(fm)) if (!(k in next)) delete fm[k];
        Object.assign(fm, next);
      });
      return file;
    }
    const props = orderProps(order);
    const { made, old } = await this.make(() => this.books().get(order.id), ORDER, String(props.title), undefined, joinNote(props, `\`\`\`raf\norder\n\`\`\`\n\n${text ? `${text}\n` : ""}`));
    return (made ?? old) as TFile;
  }

  /**
   * Writes on every item how many are left, so that tables can show it. Every device counts by itself, and it isn't
   * synced: what came in and what was sold are, so two devices that sell at once never disagree.
   */
  private async recount(): Promise<void> {
    await this.fitting;
    if (!this.inventory) return;
    for (const { path, props } of this.entries()) {
      const { stock } = this.goodsOf(props);
      if (props.stock === stock) continue;
      const file = this.app.vault.getFileByPath(path);
      // Nobody changed this note, so it must not seem newer than on another device.
      if (file) await this.rewrite(file, (p) => ({ ...p, stock: this.goodsOf(p).stock }));
    }
    await this.sortOut();
  }

  /** Where things go once none is left, so that nothing sold has to be deleted. */
  get oldStock(): string {
    return `${this.folder}/${OLD}`;
  }
  isOld(file: TAbstractFile): boolean {
    return file.path.startsWith(`${this.oldStock}/`);
  }
  /** Moves what was sold out to the old stock, and what is there again back to its shelf. */
  private async sortOut(): Promise<void> {
    const moved = new Map<string, string>();
    for (const { path, kind, props } of this.entries()) {
      const file = this.app.vault.getFileByPath(path);
      const gone = this.inventory && this.goodsOf(props).stock <= 0;
      if (!file || gone === this.isOld(file)) continue;
      const folder = gone ? await this.openOld() : this.folderOf(kind);
      await this.ensureFolder(folder);
      const to = this.freeIn(folder, file.basename);
      try {
        await this.app.vault.rename(file, to);
        moved.set(path, to);
      } catch (e) {
        console.error("Raf: could not move", path, e);
      }
    }
    if (moved.size) await this.relink(moved);
  }
  /** The first time, the shelf also gets a view for it. */
  private async openOld(): Promise<string> {
    const { vault } = this.app;
    if (!(await vault.adapter.exists(this.oldStock))) {
      const base = vault.getFileByPath(this.basePath);
      if (base) await vault.process(base, withOld);
      await this.ensureFolder(this.oldStock);
    }
    return this.oldStock;
  }
  /** Links with a whole path in them. Others find a note wherever it is. */
  private async relink(moved: Map<string, string>): Promise<void> {
    const { vault, metadataCache } = this.app;
    const to = (link: string) => moved.get(link) ?? moved.get(`${link}.md`)?.slice(0, -3);
    for (const f of vault.getMarkdownFiles()) {
      if (Object.keys(metadataCache.resolvedLinks[f.path] ?? {}).some((path) => moved.has(path))) await vault.process(f, (s) => replaceLinks(s, to));
    }
  }
  private async rewrite(file: TFile, change: (props: Props) => Props): Promise<void> {
    await this.app.vault.process(file, (note) => {
      const { props, body } = splitNote(note);
      const next = change(props);
      return JSON.stringify(next) === JSON.stringify(props) ? note : joinNote(next, body);
    }, { mtime: file.stat.mtime + 1 });
  }

  /** After it became an inventory, or a library again. Nothing that is written in the notes is lost. */
  fit(): Promise<void> {
    const work = this.fitting.then(async () => {
      const { inventory } = this;
      await this.setUp();
      const base = this.app.vault.getFileByPath(this.basePath);
      if (base) await this.app.vault.process(base, (s) => fitBase(s, this.folder, inventory));
      for (const { path, props } of this.entries()) {
        const file = this.app.vault.getFileByPath(path);
        const counted = amount(props.stock);
        if (!file || props.stock === undefined) continue;
        // A list with a stock of its own keeps its numbers.
        if (inventory && props.received === undefined && counted !== undefined) await this.rewrite(file, (p) => ({ ...p, received: counted + this.soldOf(p) }));
        else if (!inventory) await this.rewrite(file, ({ stock: _, ...p }) => p);
      }
      if (!inventory) await this.sortOut();
    });
    this.fitting = work.catch(() => undefined);
    return work.finally(() => this.changed());
  }

  /** Also its shelf and its templates. */
  contains(file: TAbstractFile): boolean {
    return file.path.startsWith(`${this.folder}/`);
  }

  // Moving to another folder

  /** Brings everything along from the folder this library had before. Returns how many notes moved. Nothing is overwritten. */
  async moveFrom(old: string): Promise<number> {
    const { vault } = this.app;
    const now = this.folder;
    const root = vault.getAbstractFileByPath(old);
    if (old === now) return 0;
    if (!(root instanceof TFolder)) {
      await this.repair();
      return 0;
    }
    const inside = (dir: string) => (f: TAbstractFile) => f.path.startsWith(`${dir}/`);
    const files = vault.getAllLoadedFiles().filter((f): f is TFile => f instanceof TFile && inside(old)(f) && !(inside(now)(f) && inside(old)({ path: `${now}/` } as TAbstractFile)));
    const notes = files.filter((f) => toKind(this.props(f)?.type) && !f.path.startsWith(`${old}/Templates/`)).length;
    const from = new Map(files.map((f) => [f, f.path]));
    if (!vault.getAbstractFileByPath(now) && !inside(old)({ path: now } as TAbstractFile)) {
      if (now.includes("/")) await this.ensureFolder(now.slice(0, now.lastIndexOf("/")));
      await vault.rename(root, now);
    } else {
      const starters = new Set([...inEach(() => [...Object.keys(STARTER_TEMPLATES).map(starter), baseFile(old), baseFile(now)]).flat()]);
      const isStarter = async (f: TFile) => ["md", "base"].includes(f.extension) && starters.has(await vault.read(f));
      const shelf = async (f: TFile) => (await vault.read(f)).split(`inFolder(${JSON.stringify(old)})`).join(`inFolder(${JSON.stringify(now)})`);
      const sameShelf = async (a: TFile, b: TFile) => a.extension === "base" && b.extension === "base" && (await shelf(a)) === (await shelf(b));
      for (const file of files) {
        let to = `${now}${file.path.slice(old.length)}`;
        const there = vault.getFileByPath(to);
        if (there) {
          // Made by Raf and never changed: the other one counts.
          if ((await isStarter(file)) || (await sameShelf(file, there))) {
            await this.app.fileManager.trashFile(file);
            from.delete(file);
            continue;
          }
          if (await isStarter(there)) await this.app.fileManager.trashFile(there);
          else for (let n = 2; await vault.adapter.exists(to); n++) to = `${now}${file.path.slice(old.length, -file.extension.length - 1)} ${n}.${file.extension}`;
        }
        await this.ensureFolder(to.slice(0, to.lastIndexOf("/")));
        await vault.rename(file, to);
      }
      await this.dropEmpty(old).catch((e) => console.error("Raf: could not tidy up", old, e));
    }
    await this.settle(old, new Map([...from].map(([f, path]) => [path, f.path])));
    await this.repair();
    this.changed();
    return notes;
  }

  /** The shelf still looks in the folder it was made for, if that was renamed without Raf noticing. */
  private async repair(): Promise<void> {
    const { vault } = this.app;
    const base = vault.getFileByPath(this.basePath) ?? vault.getFileByPath(`${this.folder}/Library.base`);
    const old = base && (await vault.read(base)).match(/inFolder\("([^"]+)"\)/)?.[1];
    if (!old || old === this.folder) return;
    const here = vault.getAllLoadedFiles().filter((f) => f instanceof TFile && this.contains(f));
    await this.settle(old, new Map(vault.getAbstractFileByPath(old) ? [] : here.map((f) => [old + f.path.slice(this.folder.length), f.path])));
  }

  /** Makes the shelf and the links fit after files moved here, from old paths to new ones. */
  async settle(old: string, moved: Map<string, string>): Promise<void> {
    const { vault, metadataCache } = this.app;
    const base = vault.getFileByPath(`${this.folder}/${old.split("/").pop()}.base`);
    if (base && base.path !== this.basePath && !vault.getFileByPath(this.basePath)) await vault.rename(base, this.basePath);
    for (const f of vault.getAllLoadedFiles()) {
      if (f instanceof TFile && f.extension === "base" && this.contains(f)) await vault.process(f, (s) => s.split(`inFolder(${JSON.stringify(old)})`).join(`inFolder(${JSON.stringify(this.folder)})`));
    }
    const there = (path: string) => !!(vault.getFileByPath(path) ?? vault.getFileByPath(`${path}.md`));
    const target = (link: string) => {
      const known = moved.get(link) ?? moved.get(`${link}.md`)?.slice(0, -3);
      if (known || !link.startsWith(`${old}/`)) return known;
      // From an earlier move that left the links behind.
      const here = this.folder + link.slice(old.length);
      return !there(link) && there(here) ? here : undefined;
    };
    const linking = vault.getMarkdownFiles().filter((f) => this.contains(f) || Object.keys(metadataCache.resolvedLinks[f.path] ?? {}).some((path) => moved.has(path)));
    for (const f of linking) {
      await vault.process(f, (s) => replaceLinks(s, target));
    }
  }

  private async isEmpty(path: string): Promise<boolean> {
    const { files, folders } = await this.app.vault.adapter.list(path);
    if (files.length) return false;
    for (const f of folders) if (!(await this.isEmpty(f))) return false;
    return true;
  }
  /** Moves folders without any file in them to the trash. */
  private async dropEmpty(path: string): Promise<void> {
    const folder = this.app.vault.getAbstractFileByPath(path);
    if (!(folder instanceof TFolder)) return;
    if (await this.isEmpty(path)) {
      await this.app.fileManager.trashFile(folder);
      return;
    }
    for (const f of (await this.app.vault.adapter.list(path)).folders) await this.dropEmpty(f);
  }

  owns(file: TAbstractFile): boolean {
    return file.path.startsWith(`${this.folder}/`) && !file.path.startsWith(`${this.templates}/`);
  }

  props(file: TFile): Props | undefined {
    return this.app.metadataCache.getFileCache(file)?.frontmatter;
  }

  /** By ISBN or barcode. A book can have both. */
  byCode(code: string | undefined): TFile | undefined {
    if (!code) return undefined;
    const all = [this.books().get(code) ?? [], this.barcodes.get(code) ?? []].flat();
    // Of several listings, one that can still be sold.
    return (all.length > 1 && this.inventory ? all.find((f) => this.goodsOf(this.props(f) ?? {}).stock > 0) : undefined) ?? all[0];
  }

  find(book: BookData): TFile | undefined {
    this.books();
    const code = codeOf(book);
    const known = this.byCode(book.isbn) ?? this.byCode(book.barcode);
    if (known) return known;
    const kind = book.kind ?? "book";
    const film = KIND[kind].like === "movie";
    const author = fold(book.authors?.[0] ?? "");
    return this.titles.get(`${kind}|${fold(book.title ?? "")}`)?.find((f) => {
      const p = this.props(f) ?? [...this.recent.values()].find((r) => r.file === f)?.props;
      if (!p) return false;
      // Another code is another edition, so names only count when one of the two has none.
      if (code && codeIn(p, kind)) return false;
      if (book.volume && Number(p.volume) && book.volume !== Number(p.volume)) return false;
      if (film && book.year && Number(p.year) && Math.abs(book.year - Number(p.year)) > 1) return false;
      const theirs = fold(creators(p, kind)[0] ?? "");
      // Film searches often leave the director out.
      return theirs === author || (film && (!author || !theirs));
    });
  }

  /**
   * Looks up an ISBN or barcode and adds what it is, with labels such as the column it stands in.
   * Something that is there already gets the labels too, so scanning is also how to move things.
   */
  async addCode(code: string, template?: string, labels: Label[] = [], another = this.inventory || this.settings().countCopies): Promise<AddResult> {
    // Two scanners may read two copies while the first one is still looked up.
    const second = this.adding.has(code);
    const result = await this.lookUp(code, template);
    if (another && result.file && (second || result.state === "exists")) {
      return { ...result, state: "exists", copies: await this.addCopy(result.file, 1, labels) };
    }
    if (result.file) await this.label(result.file, labels).catch((e) => console.error("Raf: could not label", code, e));
    return result;
  }

  /** Counts another copy, or one less. Returns how many there are. */
  async addCopy(file: TFile, by = 1, labels: Label[] = [], difference: string[] = []): Promise<number> {
    let n = 1;
    if (this.inventory) {
      await this.app.fileManager.processFrontMatter(file, (fm: Props) => {
        Object.assign(fm, labelProps(labels), { received: receivedOf(fm) + by });
        fm.stock = n = this.goodsOf(fm).stock;
      });
      return n;
    }
    await this.app.fileManager.processFrontMatter(file, (fm: Props) => {
      if (by < 0) n = removeCopy(fm, slotsOf(fm));
      else {
        n = slotsOf(fm) + by;
        fm.copies = n;
        if (difference.length) fm[keyFor("difference", n)] = difference;
      }
      // It may stand somewhere else than the first one, so both places are kept.
      for (const [k, v] of Object.entries(labelProps(labels))) {
        // What this one cost says nothing about the others.
        const paid = parseKey(k);
        if (paid) {
          fm[keyFor(paid.field, n)] = v;
          continue;
        }
        const have = [fm[k]].flat().filter((x) => x !== null && x !== undefined && x !== "");
        if (!have.some((x) => String(x) === String(v))) fm[k] = have.length ? [...have, v] : v;
      }
    });
    return n;
  }

  /** Writes what was paid for each copy, and how many there are. */
  async savePurchases(file: TFile, all: (Purchase & { photo?: ArrayBuffer })[]): Promise<void> {
    const ready: Purchase[] = [];
    for (const { price, currency, bought, bill, difference, photo } of all) {
      ready.push({ price, currency, bought, difference, bill: photo ? link(await this.writePicture(this.bills, `${shortName(this.title(file))} ${crypto.randomUUID().slice(0, 8)}.jpg`, photo)) : bill });
    }
    await this.app.fileManager.processFrontMatter(file, (fm: Props) => writePurchases(fm, ready));
  }

  /** Names of the photos of bills that notes have, but this device doesn't. An older version kept them as they were sent. */
  async missingBills(): Promise<string[]> {
    const names = new Set<string>();
    for (const { path, props } of this.entries()) {
      const bills = Object.entries(props).filter(([k, v]) => typeof v === "string" && parseKey(k)?.field === "bill") as [string, string][];
      if (bills.some(([, v]) => v.startsWith(BILL))) {
        const file = this.app.vault.getFileByPath(path);
        if (file) await this.app.fileManager.processFrontMatter(file, (fm: Props) => {
          for (const { key, name } of sentPictures(fm)) if (key !== "cover") fm[key] = link(`${this.bills}/${name}`);
        });
      }
      for (const [, v] of bills) {
        const at = v.replace(/^!?\[\[|(\|.*)?\]\]$/g, "");
        const name = coverName(v.startsWith(BILL) ? v.slice(BILL.length) : at.startsWith(`${this.bills}/`) ? at.slice(this.bills.length + 1) : "");
        if (name && !this.app.vault.getFileByPath(`${this.bills}/${name}`)) names.add(name);
      }
    }
    return [...names];
  }

  billFile(bill: string | undefined, from: TFile): TFile | null {
    if (!bill) return null;
    const name = bill.startsWith(BILL) ? coverName(bill.slice(BILL.length)) : null;
    return this.linked(name ? `${this.bills}/${name}` : bill, from);
  }
  billSrc(bill: string | undefined, from: TFile): string | null {
    const file = this.billFile(bill, from);
    return file && this.app.vault.getResourcePath(file);
  }

  /** How far it was read or watched. Starting and reaching the end change the status as well. */
  async setProgress(file: TFile, at: number): Promise<void> {
    await this.app.fileManager.processFrontMatter(file, (fm: Props) => {
      const { statuses, doing, done } = KIND[toKind(fm.type) ?? "book"];
      const total = reachOf(fm)?.total ?? 0;
      fm.progress = at;
      if (total && at >= total) {
        fm.status = done;
        fm.finished ||= today();
      } else if (at > 0 && (!fm.status || fm.status === statuses[0])) {
        fm.status = doing;
        fm.started ||= today();
      }
    });
  }

  /** Which volumes, issues or seasons of a series are there. */
  async setOwned(file: TFile, change: (have: Set<number>) => Set<number>): Promise<void> {
    await this.app.fileManager.processFrontMatter(file, (fm: Props) => {
      const now = toRanges(change(parseRanges(fm.owned)));
      if (now) fm.owned = now;
      else delete fm.owned;
    });
  }

  /** Notes who has it now, or that it is back. */
  async lend(file: TFile, loan: Loan | null): Promise<void> {
    await this.app.fileManager.processFrontMatter(file, (fm: Props) => writeLoan(fm, loan));
    const base = loan && this.app.vault.getFileByPath(this.basePath);
    if (base && !this.inventory && withLoans(await this.app.vault.read(base)) !== (await this.app.vault.read(base))) await this.app.vault.process(base, withLoans);
  }

  /** Links files, such as an e-book, to a note. The files themselves stay as they are. */
  async link(file: TFile, links: string[]): Promise<void> {
    await this.app.fileManager.processFrontMatter(file, (fm: Props) => {
      const have = [fm.files].flat().filter((x) => typeof x === "string" && x);
      fm.files = [...have, ...links.filter((l) => !have.includes(l))];
    });
  }
  async unlink(file: TFile, link: string): Promise<void> {
    await this.app.fileManager.processFrontMatter(file, (fm: Props) => {
      const left = [fm.files].flat().filter((x) => typeof x === "string" && x && x !== link);
      if (left.length) fm.files = left;
      else delete fm.files;
    });
  }
  /** Where a file for a note goes in the vault. `make` is false if it is there already. */
  async placeFor(note: TFile, name: string, size: number): Promise<{ path: string; make: boolean }> {
    const folder = `${this.folder}/Files/${shortName(this.title(note))}`;
    const [, stem, extension] = name.match(/^(.*)\.([^.]+)$/) ?? ["", name, ""];
    await this.ensureFolder(folder);
    for (let n = 1; ; n++) {
      const path = `${folder}/${safeName(stem)}${n > 1 ? ` ${n}` : ""}.${extension}`;
      if (!(await this.app.vault.adapter.exists(path))) return { path, make: true };
      if ((await this.app.vault.adapter.stat(path))?.size === size) return { path, make: false };
    }
  }

  async label(file: TFile, labels: Label[]): Promise<void> {
    const props = labelProps(labels);
    if (!Object.keys(props).length) return;
    await this.app.fileManager.processFrontMatter(file, (fm: Props) => void Object.assign(fm, props));
  }

  /** Two quick scans of one thing share the same work. */
  private lookUp(code: string, template?: string): Promise<AddResult> {
    const running = this.adding.get(code);
    if (running) return running;
    const work = this.turn(() => this.addNew(code, template))
      .catch((e): AddResult => {
        console.error("Raf: could not add", code, e);
        return { state: "failed" };
      })
      .finally(() => this.adding.delete(code));
    this.adding.set(code, work);
    return work;
  }

  /** Several scanners can be fast, and sources refuse to answer when asked too much at once. */
  private async turn<T>(work: () => Promise<T>): Promise<T> {
    if (this.busy >= 3) await new Promise<void>((go) => this.line.push(go));
    else this.busy++;
    try {
      return await work();
    } finally {
      const next = this.line.shift();
      if (next) next();
      else this.busy--;
    }
  }

  private async addNew(code: string, template?: string): Promise<AddResult> {
    const have = this.byCode(code);
    if (have) return { state: "exists", file: have, title: this.title(have) };
    const { book, report } = await lookupCode(code, this.lookup());
    if (!book.title) {
      const offline = report.every((r) => r.state === "failed" || r.state === "needs key");
      return { state: offline ? "failed" : "missing", report };
    }
    return { ...(await this.add(book, template)), report };
  }

  /** `code` is what was scanned, if the search was for something no source knew. */
  async addHit(hit: SearchHit, template?: string, code?: string): Promise<AddResult> {
    const have = this.find(hit.merged);
    if (have) return { state: "exists", file: have, title: this.title(have) };
    return this.add(await completeHit(hit, this.lookup(), code), template);
  }

  /**
   * Adds something from a file, or completes what is there already. With `lookUp`, sources add what the file
   * doesn't say. The file's own details always count more than theirs.
   */
  async bring(item: Incoming, how: Clash, lookUp: boolean): Promise<BringResult> {
    const own = toBook(item);
    const title = own.title ?? item.code ?? "";
    const have = this.findIncoming(item);
    if (have) return this.complete(have, item, how);
    let book = own;
    let offline = false;
    let found = false;
    if (item.offer && !item.code && item.offer.lookUp && lookUp) {
      const { book: known, failed } = await this.turn(() => lookupName(own, this.lookup())).catch((e) => {
        console.error("Raf: could not look up", title, e);
        return { book: null, failed: true };
      });
      offline = failed;
      found = !!known;
      if (known) book = { ...known, ...own, kind: item.kind };
      if (known && own.cover) book.covers = [own.cover, ...(known.covers ?? [])];
    }
    if (item.code && lookUp) {
      const { book: known, report } = await this.turn(() => lookupCode(item.code as string, this.lookup()));
      offline = !known.title && report.some((r) => r.state === "failed");
      book = { ...known, ...own, kind: own.title || !known.kind ? item.kind : known.kind };
      if (book.kind && book.kind !== item.kind) {
        // Only the code told what it is.
        const role = roleOf(item.props.status);
        item = { ...item, kind: book.kind, props: { ...item.props, ...(role ? { status: statusFor(role, book.kind) } : {}) } };
      }
      // The file's cover first, then those of the sources.
      if (own.cover) book.covers = [own.cover, ...(known.covers ?? [])];
    }
    if (!book.title) return { state: offline ? "failed" : "missing", title };
    const { state, file } = await this.add(book, undefined, item.picture?.slice().buffer as ArrayBuffer | undefined, item);
    // It came twice, or another device brought it in the meantime.
    if (state === "exists" && file) return this.complete(file, item, how);
    return { state: "added", file, title: book.title, ...(found ? { found } : {}), ...(file && this.isOld(file) ? { old: true } : {}) };
  }

  findIncoming(item: Incoming): TFile | undefined {
    const listing = listingOf(item.props);
    // Never by its ISBN or title, as another listing can be the same book. One from an earlier version only has the link.
    if (listing) return this.books().get(`l:${listing}`) ?? (typeof item.props.url === "string" ? this.urls.get(item.props.url) : undefined);
    const id = item.props.bookId;
    return (typeof id === "string" ? this.books().get(id) : undefined) ?? this.find(toBook(item));
  }

  private async complete(file: TFile, item: Incoming, how: Clash): Promise<BringResult> {
    const title = this.title(file);
    if (item.offer) return this.follow(file, item, how, title);
    if (how === "skip") return { state: "same", file, title };
    if (how === "copy" && this.inventory) {
      await this.addCopy(file, receivedOf(item.props));
      return { state: "changed", file, title };
    }
    if (how === "copy") {
      const n = await this.addCopy(file, copiesOf(item.props));
      await this.app.fileManager.processFrontMatter(file, (fm: Props) => {
        for (const [k, v] of Object.entries(item.props)) {
          const paid = parseKey(k);
          if (paid) fm[keyFor(paid.field, n - copiesOf(item.props) + paid.copy)] = v;
        }
      });
      return { state: "changed", file, title: t`${title} (${n} copies)` };
    }
    const before = await this.app.vault.read(file);
    const picture = item.picture && (how === "update" || !splitNote(before).props.cover) ? await this.saveImage(item.picture.slice().buffer as ArrayBuffer, title) : undefined;
    await this.app.vault.process(file, (note) => {
      const { props, body } = splitNote(note);
      const found = changesFor(props, item, how);
      const changes: Props = { ...(this.inventory ? untracked(found) : found), ...(picture ? { cover: picture } : {}) };
      // A list says how many there are now.
      if (this.inventory && typeof changes.received === "number") changes.received += this.soldOf(props);
      const text = putUnder(putUnder(body, "Review", item.review), "Notes", item.notes);
      return Object.keys(changes).length || text !== body ? joinNote({ ...props, ...changes }, text) : note;
    });
    return { state: (await this.app.vault.read(file)) === before ? "same" : "changed", file, title };
  }

  /** For something in a shop's list: its price and stock become those of the list, whatever happens to the rest. */
  private async follow(file: TFile, item: Incoming, how: Clash, title: string): Promise<BringResult> {
    const { stock, asOf } = item.offer as Offer;
    const before = await this.app.vault.read(file);
    const raw = splitNote(before).props.cover;
    const wanted = typeof item.props.title === "string" && item.download && item.cover && (!raw || /^https?:/.test(String(raw)));
    const saved = wanted ? await this.saveCover(toBook(item), `l:${listingOf(item.props)}`, true) : undefined;
    let sold = false;
    await this.app.vault.process(file, (note) => {
      const { props, body } = splitNote(note);
      const id = bookId(props);
      const { received, sellPrice, unavailable, ...rest } = item.props;
      const next: Props = { ...props, ...(how === "skip" ? {} : untracked(changesFor(props, { ...item, props: rest }, how === "update" ? "update" : "fill"))), listing: item.props.listing };
      if (sellPrice !== undefined) next.sellPrice = sellPrice;
      if (unavailable !== undefined) next.unavailable = unavailable;
      else if (stock) delete next.unavailable;
      // Orders know it by the id it had.
      const now = bookId(next);
      if (id && id !== now) {
        const ids = [id, props.bookId, toIsbn13(props.isbn), toEan13(props.barcode), ...[props.soldAs].flat()].filter((x) => typeof x === "string");
        next.soldAs = [...new Set(ids)];
      }
      if (stock !== undefined) {
        const gone = this.soldOf(next);
        const mine = receivedOf(props) - gone;
        // An order from the same day or later may not be in the list yet.
        const last = this.orders().find(({ order }) => !order.cancelled && order.lines.some((l) => l.item === now || [next.soldAs].flat().includes(l.item)))?.order;
        sold = !!asOf && !!last && last.date.slice(0, 10) >= asOf && mine < stock;
        if (!sold && mine !== stock) next.received = stock + gone;
        if (!sold && this.inventory) next.stock = stock;
      }
      if (saved) next.cover = saved;
      else if (!props.cover && item.cover) next.cover = item.cover;
      const text = how === "skip" ? body : putUnder(body, "Notes", item.notes);
      return JSON.stringify(next) === JSON.stringify(props) && text === body ? note : joinNote(next, text);
    });
    const after = await this.app.vault.read(file);
    return { state: after === before ? "same" : "changed", file, title, ...(sold ? { sold } : {}), ...(stock === 0 ? { old: true } : {}) };
  }

  /** `image` is a cover the user chose, and `item` has what a file says about it besides. */
  async add(book: BookData, template?: string, image?: Picture, item?: Incoming): Promise<AddResult> {
    const listing = listingOf(item?.props);
    const there = () => (listing && item ? this.findIncoming(item) : this.find(book));
    const have = there();
    if (have) return { state: "exists", file: have, title: this.title(have) };
    const kind = book.kind ?? "book";
    const own = codeOf(book) || listing ? undefined : typeof item?.props.bookId === "string" ? item.props.bookId : crypto.randomUUID();
    const cover = image ? await this.saveImage(image, book.title ?? "") : await this.saveCover(book, listing ? `l:${listing}` : own, item?.download);
    let note = render(await this.readTemplate(template ?? this.templateFor(kind)), book, cover);
    if (own || item) {
      const { props, body } = splitNote(note);
      note = joinNote({ ...props, ...item?.props, type: kind, ...(own ? { bookId: own } : {}) }, item ? bodyFor(item, body) : body);
    }
    if (this.inventory) {
      const { props, body } = splitNote(note);
      const goods = untracked(props);
      note = joinNote({ ...goods, received: receivedOf(goods) }, body);
    }
    const sold = this.inventory && this.goodsOf(splitNote(note).props).stock <= 0;
    const file = await this.make(there, kind, book.title ?? "", book.authors?.[0], note, sold);
    if (file.old) return { state: "exists", file: file.old, title: this.title(file.old) };
    return { state: "added", file: file.made, title: book.title };
  }

  private make(existing: () => TFile | undefined, kind: Kind | typeof ORDER, title: string, author: string | undefined, note: string, sold = false): Promise<{ old?: TFile; made?: TFile }> {
    const work = this.making.then(async () => {
      await this.setUp();
      const folder = sold ? await this.openOld() : this.folderOf(kind);
      await this.ensureFolder(folder);
      const old = existing();
      if (old) return { old };
      const made = await this.app.vault.create(this.freeIn(folder, title, author), note);
      this.remember(splitNote(note).props, made);
      return { made };
    });
    this.making = work.catch(() => undefined);
    return work;
  }

  private folderOf(kind: Kind | typeof ORDER): string {
    return `${this.folder}/${kind === ORDER ? "Orders" : KIND[kind].many}`;
  }

  private remember(props: Props, file: TFile): void {
    const id = bookId(props);
    if (id) this.recent.set(id, { file, props });
    this.changed();
  }

  title(file: TFile): string {
    return String(this.props(file)?.title ?? file.basename);
  }

  /** Looks something up again and fills in what its note is missing. Returns how many properties were added. */
  async refresh(file: TFile): Promise<number> {
    const before = this.props(file) ?? {};
    const kind = toKind(before.type) ?? "book";
    const code = codeIn(before, kind);
    const again = code ? null : await byUrl(before.url, kind, this.lookup());
    if (!code && !again) throw new Error(t("This one has no ISBN or barcode to look up, and its link isn't from a source"));
    const book = again ?? (await lookupCode(code as string, this.lookup())).book;
    if (!book.title) throw new Error(t("No source knows this one"));
    const cover = before.cover ? undefined : await this.saveCover(book);
    let added = 0;
    await this.app.fileManager.processFrontMatter(file, (fm: Props) => {
      for (const [k, v] of Object.entries(compact(itemProps(book, cover) as unknown as BookData))) {
        // A series that goes on gets longer.
        const grown = again && GROWS.includes(k) && JSON.stringify(fm[k]) !== JSON.stringify(v);
        if (grown || fm[k] === undefined || fm[k] === null || fm[k] === "") {
          fm[k] = v;
          added++;
        }
      }
    });
    return added;
  }

  async setStatus(file: TFile, status: string): Promise<void> {
    await this.app.fileManager.processFrontMatter(file, (fm: Props) => {
      const { doing, done } = KIND[toKind(fm.type) ?? "book"];
      fm.status = status;
      if (status === doing && !fm.started) fm.started = today();
      if (status === done) {
        if (!fm.finished) fm.finished = today();
        const total = reachOf(fm)?.total;
        if (total) fm.progress = total;
      }
    });
  }

  /** Reads a note back into the form that sources answer in. */
  read(file: TFile): BookData {
    const p = this.props(file) ?? {};
    const kind = toKind(p.type) ?? "book";
    const text = (k: string) => (typeof p[k] === "string" || typeof p[k] === "number" ? String(p[k]) : undefined);
    const many = (k: string) => (Array.isArray(p[k]) ? (p[k] as unknown[]).map(String) : text(k) ? [text(k) as string] : undefined);
    const number = (k: string) => Number(p[k]) || undefined;
    const lengths = many("episodesPerSeason")?.flatMap((x) => x.split(",")).map(Number).filter((n) => n > 0);
    return {
      series: many("series")?.join(", "), volume: number("volume"), volumes: number("volumes"), issues: number("issues"), chapters: number("chapters"),
      seasons: number("seasons"), episodes: number("episodes"), episodesPerSeason: lengths?.length ? lengths : undefined,
      source: "", kind, title: this.title(file), subtitle: text("subtitle"), originalTitle: text("originalTitle"), authors: creators(p, kind),
      translators: many("translators"), cast: many("cast"), publisher: text(KIND[kind].maker), year: number("year"), pages: number("pages"),
      minutes: number("minutes"), format: text("format"), discs: number("discs"), edition: text("edition"), big: typeof p.big === "boolean" ? p.big : undefined,
      isbn: text("isbn"), barcode: toEan13(p.barcode) ?? undefined, language: text("language"), genres: many("genres"), url: text("url"),
    };
  }

  /** Writes details the user changed. Emptied ones are removed. */
  async edit(file: TFile, book: BookData, image?: Picture | null): Promise<void> {
    const cover = image ? await this.saveImage(image, book.title ?? "") : undefined;
    await this.app.fileManager.processFrontMatter(file, (fm: Props) => {
      const [was, now] = [toKind(fm.type) ?? "book", book.kind ?? "book"];
      const id = bookId(fm);
      if (was !== now) {
        const old = KIND[was];
        const at = [old.statuses[0], old.doing, old.done, "dropped"].indexOf(String(fm.status));
        const { statuses, doing, done } = KIND[now];
        if (at >= 0) fm.status = [statuses[0], doing, done, "dropped"][at] ?? statuses[0];
        fm.type = now;
        delete fm[old.creator];
        delete fm[old.maker];
      }
      for (const [k, v] of Object.entries(itemProps(book, cover))) {
        if (k === "type" || k === "added" || (k === "cover" && image === undefined) || (v !== undefined && !Array.isArray(v) && String(fm[k]) === String(v))) continue;
        if (v === undefined || v === "" || (Array.isArray(v) && !v.length)) delete fm[k];
        else fm[k] = v;
      }
      // Orders know it by the id it had.
      const after = bookId(fm);
      if (id && id !== after && id !== fm.bookId && soldIn(this.orders().map((o) => o.order)).has(id)) fm.soldAs = [...new Set([...[fm.soldAs].flat().filter((x) => typeof x === "string"), id])].filter((x) => x !== after);
    });
  }

  // Templates

  private get starters(): [string, string][] {
    return Object.keys(STARTER_TEMPLATES).filter((name) => name !== ITEM || this.inventory).map((name) => [name, starter(name)]);
  }

  templateNames(): string[] {
    const folder = this.app.vault.getAbstractFileByPath(this.templates);
    const own = folder instanceof TFolder ? folder.children.filter((f): f is TFile => f instanceof TFile && f.extension === "md") : [];
    return (own.length ? own.map((f) => f.basename) : this.starters.map(([name]) => name)).sort();
  }

  templateFile(name: string): TFile | null {
    return this.app.vault.getFileByPath(`${this.templates}/${name}.md`);
  }

  private async readTemplate(name: string): Promise<string> {
    const file = this.templateFile(name);
    return file ? this.app.vault.read(file) : starter(name);
  }

  // Templates for importing

  private get importTemplates(): string {
    return `${this.templates}/Import`;
  }
  /** Those in the folder first, as they may be a changed one that comes with Raf. Broken ones are left out, with what is wrong. */
  async readImportTemplates(): Promise<{ all: ImportTemplate[]; broken: { name: string; why: string }[] }> {
    const all: ImportTemplate[] = [];
    const broken: { name: string; why: string }[] = [];
    for (const f of this.app.vault.getMarkdownFiles().filter((f) => f.path.startsWith(`${this.importTemplates}/`))) {
      try {
        all.push(parseTemplate(await this.app.vault.read(f), Object.keys(TARGETS)));
      } catch (e) {
        broken.push({ name: f.basename, why: (e as Error).message });
      }
    }
    for (const x of BUILT_IN) if (!all.some((y) => y.code === x.code)) all.push(parseTemplate(JSON.stringify(x), Object.keys(TARGETS)));
    return { all, broken };
  }
  /** Keeps a template from a file as a note, where it can be changed and shared. Replaces one with the same code. */
  async saveImportTemplate(text: string): Promise<ImportTemplate> {
    const template = parseTemplate(text, Object.keys(TARGETS));
    const { vault } = this.app;
    const note = /^```/m.test(text) ? text : `\`\`\`json\n${text.replace(/^\ufeff/, "").trim()}\n\`\`\`\n`;
    await this.ensureFolder(this.importTemplates);
    const path = `${this.importTemplates}/${safeName(template.code)}.md`;
    const old = vault.getFileByPath(path);
    if (old) await vault.process(old, () => note);
    else await vault.create(path, note);
    return template;
  }

  async useTemplate(file: TFile, name: string): Promise<void> {
    const cover = this.props(file)?.cover;
    const rendered = render(await this.readTemplate(name), this.read(file), typeof cover === "string" ? cover : undefined);
    const { props, body } = splitNote(rendered);
    await this.app.vault.process(file, (note) => applyTemplate(note, this.inventory ? joinNote(untracked(props), body) : rendered));
  }

  // Files

  /** Creates the folders, starter templates and Library.base if they aren't there. */
  async setUp(): Promise<void> {
    const { vault } = this.app;
    const fresh = !(await vault.adapter.exists(this.templates));
    await this.ensureFolder(this.templates);
    // A library that became an inventory only lacks the one for that.
    for (const [name, text] of this.starters) if (fresh || name === ITEM) await this.createMissing(`${this.templates}/${name}.md`, () => vault.create(`${this.templates}/${name}.md`, text));
    await this.createMissing(this.basePath, () => vault.create(this.basePath, this.inventory ? stockBase(this.folder) : baseFile(this.folder)));
    if (this.inventory) await this.createMissing(`${this.folder}/Orders.base`, () => vault.create(`${this.folder}/Orders.base`, ordersBase(this.folder)));
  }

  /** For a library that an older version made: its shelf wouldn't show the new kinds. */
  async widen(): Promise<void> {
    const file = this.app.vault.getFileByPath(this.basePath);
    if (file && widenBase(await this.app.vault.read(file)) !== (await this.app.vault.read(file))) await this.app.vault.process(file, widenBase);
  }

  private async ensureFolder(path: string): Promise<void> {
    let at = "";
    for (const part of path.split("/")) {
      at = at ? `${at}/${part}` : part;
      const path = at;
      await this.createMissing(path, () => this.app.vault.createFolder(path));
    }
  }

  /** Something else may create it at the same moment, which is just as well. */
  private async createMissing(path: string, create: () => Promise<unknown>): Promise<void> {
    const { adapter } = this.app.vault;
    if (await adapter.exists(path)) return;
    await create().catch(async (e) => {
      if (!(await adapter.exists(path))) throw e;
    });
  }

  private freeIn(folder: string, title: string, author?: string): string {
    const taken = new Set(this.app.vault.getAllLoadedFiles().map((f) => f.path.toLowerCase()));
    const name = safeName(title);
    const options = [name, ...(author ? [safeName(`${name} (${author})`)] : [])];
    for (let n = 2; ; n++) {
      for (const o of options.splice(0)) {
        const path = `${folder}/${o}.md`;
        if (!taken.has(path.toLowerCase())) return path;
      }
      options.push(`${name} ${n}`);
    }
  }

  /** `own` tells apart two things with the same name and no code. */
  private async saveCover(book: BookData, own = "", download = this.settings().downloadCovers): Promise<string | undefined> {
    const urls = book.covers ?? (book.cover ? [book.cover] : []);
    if (!download) return urls[0];
    let unreachable: string | undefined;
    for (const url of urls.slice(0, 5)) {
      try {
        const res = await request({ url }, 15_000);
        const ext = res.status < 400 ? imageType(res.arrayBuffer) : null;
        if (!ext) continue;
        return link(await this.writeCover(`${own.includes(":") ? `${shortName(book.title ?? "")} ${safeName(own.slice(2))}` : (codeOf(book) ?? `${shortName(book.title ?? "")} ${own.slice(0, 8)}`)}.${ext}`, res.arrayBuffer));
      } catch {
        unreachable ??= url; // Try the next source's cover.
      }
    }
    // Shown from the web instead, once there is a connection.
    return unreachable ?? (own.includes(":") ? urls[0] : undefined);
  }

  /** Saves a cover the user chose, always as a new file, so the other device can tell it from the old one. */
  private async saveImage(image: Picture, title: string): Promise<string> {
    if (typeof image === "string") return (await this.saveCover({ source: "", title, cover: image }, crypto.randomUUID())) ?? image;
    return link(await this.writeCover(`${shortName(title)} ${crypto.randomUUID().slice(0, 8)}.jpg`, image));
  }

  writeCover(name: string, data: ArrayBuffer, bill = false): Promise<string> {
    return this.writePicture(bill ? this.bills : this.covers, name, data);
  }
  /** Never replaces an image that is already there. */
  private async writePicture(folder: string, name: string, data: ArrayBuffer): Promise<string> {
    const path = `${folder}/${name}`;
    await this.ensureFolder(folder);
    await this.createMissing(path, () => this.app.vault.createBinary(path, data));
    return path;
  }

  /** An address the shelf can show, from a link or a web address. */
  coverSrc(file: TFile): string | null {
    const raw = this.props(file)?.cover;
    if (typeof raw !== "string" || !raw) return null;
    if (/^https:\/\//.test(raw)) return raw;
    const target = this.linked(raw, file);
    return target ? this.app.vault.getResourcePath(target) : null;
  }

  private linked(cover: string, from: TFile): TFile | null {
    const link = cover.replace(/^!?\[\[|\]\]$/g, "").split("|")[0];
    // By path first: Obsidian takes a moment to find links to a new file.
    return this.app.vault.getFileByPath(link) ?? this.app.metadataCache.getFirstLinkpathDest(link, from.path);
  }

  // Exporting

  /** Every book, film and album, also if two notes are about the same one. */
  entries(): Entry[] {
    return this.app.vault.getMarkdownFiles().flatMap((file): Entry[] => {
      const props = this.owns(file) ? this.props(file) : undefined;
      const kind = toKind(props?.type);
      return props && kind ? [{ path: file.path, name: file.basename, kind, props }] : [];
    });
  }

  async textOf(path: string): Promise<{ content: string; text: string }> {
    const file = this.app.vault.getFileByPath(path);
    const content = file ? await this.app.vault.cachedRead(file) : "";
    // The card is only a picture of the properties.
    const text = content.slice(getFrontMatterInfo(content).contentStart).replace(/^```raf\b[\s\S]*?^```[ \t]*$/gm, "").trim();
    return { content, text };
  }

  async coverData(path: string): Promise<{ path: string; data: Uint8Array } | undefined> {
    const file = this.app.vault.getFileByPath(path);
    const raw = file && this.props(file)?.cover;
    const target = file && typeof raw === "string" && raw && !/^https?:/.test(raw) ? this.linked(raw, file) : null;
    return target ? { path: target.path, data: new Uint8Array(await this.app.vault.readBinary(target)) } : undefined;
  }

  /** Never replaces an earlier one. */
  async saveExport(title: string, extension: string, data: Uint8Array): Promise<TFile> {
    const folder = `${this.folder}/Exports`;
    await this.ensureFolder(folder);
    for (let n = 1; ; n++) {
      const path = `${folder}/${title}${n > 1 ? ` ${n}` : ""}.${extension}`;
      if (!(await this.app.vault.adapter.exists(path))) return this.app.vault.createBinary(path, data.slice().buffer as ArrayBuffer);
    }
  }

  // Syncing

  async record(id: string): Promise<BookRecord | null> {
    const file = this.books().get(id);
    return file ? this.toRecord(id, file, await this.app.vault.cachedRead(file)) : null;
  }

  private toRecord(id: string, file: TFile, note: string): BookRecord {
    const { props, body } = splitNote(note);
    for (const [k, v] of Object.entries(props)) {
      const [folder, sign] = k === "cover" ? [this.covers, COVER] : parseKey(k)?.field === "bill" ? [this.bills, BILL] : [];
      const local = folder && typeof v === "string" ? v.match(/^!?\[\[(.+?)(\|.*)?\]\]$/)?.[1] : undefined;
      if (local?.startsWith(`${folder}/`)) props[k] = (sign as string) + local.slice((folder as string).length + 1);
    }
    if (this.inventory) delete props.stock; // counted on each device
    return { id, name: file.basename, props, body, mtime: file.stat.mtime };
  }

  /**
   * Saves a synced note over the one with the id `from`, or as a new one. `fits` gets the note as it is at that very
   * moment: if it says no, nothing is written, so nothing typed meanwhile is lost. Also returns the pictures that are
   * missing here.
   */
  async save(theirs: BookRecord, from: string, fits: (mine: BookRecord) => boolean): Promise<{ file: TFile; missing: Sent[] } | null> {
    const existing = () => this.books().get(from) ?? this.books().get(theirs.id);
    const kind = theirs.props.type === ORDER ? ORDER : (toKind(theirs.props.type) ?? "book");
    const here = existing();
    const { made, old }: { made?: TFile; old?: TFile } = here ? { old: here } : await this.make(existing, kind, theirs.name, undefined, joinNote(this.localProps(theirs), theirs.body));
    let fit = true;
    if (old) {
      await this.app.vault.process(old, (note) => {
        fit = fits(this.toRecord(from, old, note));
        if (!fit) return note;
        const { stock } = splitNote(note).props;
        return joinNote({ ...this.localProps(theirs), ...(this.inventory && stock !== undefined ? { stock } : {}) }, theirs.body);
      });
      const [before, id] = [bookId(this.props(old)), bookId(theirs.props)];
      if (fit && before && id && before !== id) this.renamed.set(old, { old: before, id });
    }
    this.changed();
    const file = made ?? old;
    if (!fit || !file) return null;
    const missing: Sent[] = [];
    for (const p of sentPictures(theirs.props)) if (!(await this.app.vault.adapter.exists(`${p.bill ? this.bills : this.covers}/${p.name}`))) missing.push(p);
    return { file, missing };
  }

  private localProps(props: BookRecord): Props {
    const here = sentPictures(props.props).map((p) => [p.key, link(`${p.bill ? this.bills : this.covers}/${p.name}`)]);
    return here.length ? { ...props.props, ...(Object.fromEntries(here) as Props) } : props.props;
  }

  /** Whether this note is there, and in this library. */
  has(file: TFile): boolean {
    return this.app.vault.getFileByPath(file.path) === file && this.owns(file);
  }
  /** Whether a note is still there but can't be recognised, for example because its properties have a typing mistake. */
  unreadable(file: TFile): boolean {
    return this.has(file) && !bookId(this.props(file));
  }

  async trash(id: string): Promise<void> {
    const file = this.books().get(id);
    if (file) await this.app.fileManager.trashFile(file);
    this.changed();
  }

  async readCover(name: string, bill = false): Promise<ArrayBuffer | null> {
    const file = coverName(name) && this.app.vault.getFileByPath(`${bill ? this.bills : this.covers}/${name}`);
    return file ? this.app.vault.readBinary(file) : null;
  }
}

const GROWS = ["volumes", "issues", "chapters", "seasons", "episodes", "episodesPerSeason"];

/** An image, or the web address of one. */
export type Picture = ArrayBuffer | string;

const link = (path: string) => `[[${path}]]`;
const shortName = (title: string) => safeName(title).slice(0, 60).trim();
/** A picture that a note from another device has. */
interface Sent {
  key: string;
  name: string;
  bill: boolean;
}
const sentPictures = (props: Props): Sent[] =>
  Object.entries(props).flatMap(([key, v]) => {
    const bill = parseKey(key)?.field === "bill";
    const sign = key === "cover" ? COVER : bill ? BILL : null;
    const name = sign && typeof v === "string" && v.startsWith(sign) ? coverName(v.slice(sign.length)) : null;
    return name ? [{ key, name, bill }] : [];
  });

/** Only a plain image file name, never a path. */
export const coverName = (s: unknown): string | null =>
  typeof s === "string" && /^[^\x00-\x1f\\/:*?"<>|#^[\].][^\x00-\x1f\\/:*?"<>|#^[\]]{0,150}\.(jpg|png|webp|gif)$/.test(s) ? s : null;

/** Looks at the data itself: some sites answer with a web page or a 1-pixel image instead of an error. */
export function imageType(data: ArrayBuffer): "jpg" | "png" | "webp" | "gif" | null {
  if (data.byteLength < 1000) return null;
  const b = new Uint8Array(data, 0, 12);
  const text = String.fromCharCode(...b);
  if (b[0] === 0xff && b[1] === 0xd8) return "jpg";
  if (text.startsWith("\x89PNG")) return "png";
  if (text.startsWith("RIFF") && text.endsWith("WEBP")) return "webp";
  return text.startsWith("GIF8") ? "gif" : null;
}

/** What Raf may have made, in every language it speaks. */
const inEach = <T>(make: () => T): T[] => (["en", "tr"] as const).map((l) => inLanguage(l, make));

/** The names in a base in the user's language. In English, Obsidian's own names for the properties do. */
function said(base: string): string {
  const out = base.replace(/^( +(?:displayName|name): )(.+)$/gm, (_, key: string, name: string) => key + t(name));
  if (t("Title") === "Title") return out;
  const ids = [...new Set([...base.matchAll(/^ {6}- note\.(\w+)$/gm)].map((m) => m[1]))].filter((id) => !base.includes(`  note.${id}:\n`));
  return out.replace(/^views:$/m, `${ids.map((id) => `  note.${id}:\n    displayName: ${columnLabel(id)}\n`).join("")}views:`);
}

const shelf = (kind: Kind) => `  - type: raf-shelf
    name: ${KIND[kind].many}
    filters:
      and:
        - note.type == "${kind}"
    groupBy:
      property: note.status
      direction: ASC
    sort:
      - property: note.added
        direction: DESC
`;

/** Points links in a text somewhere else. `target` returns nothing for those that stay. */
const replaceLinks = (text: string, target: (link: string) => string | undefined): string =>
  text.replace(/(\[\[)([^\]|#\n]+)/g, (all, open: string, link: string) => (target(link) ? open + (target(link) as string) : all))
    .replace(/(\]\(<?)([^)>#\s]+)/g, (all, open: string, link: string) => {
      const to = target(safeDecode(link));
      return to ? open + encodeURI(to) : all;
    });

const safeDecode = (s: string): string => {
  try {
    return decodeURI(s);
  } catch {
    return s;
  }
};

/** Library.base as it was made, or changed, before there were more than three kinds. Everything else in it stays. */
export function widenBase(text: string): string {
  if (text.includes('"manga"')) return text;
  const more = KINDS.filter((k) => !["book", "movie", "music"].includes(k));
  let out = text.replace(/^([ \t]*- )note\.type == "movie"\n\1note\.type == "music"\n/m, (all, dash: string) => all + more.map((k) => `${dash}note.type == "${k}"\n`).join(""));
  if (out === text) return text;
  const views = more.map(shelf).join("");
  const table = out.search(/^ {2}- type: table$/m);
  if (table > 0) out = out.slice(0, table) + views + out.slice(table);
  return out.replace("[note.authors, note.directors, note.artists]", BY).replace('read: if(pages, (progress / pages * 100).round() + "%", "")', READ);
}
const BY = "[note.authors, note.directors, note.creators, note.artists]";
const READ = 'read: if(episodes, progress + " / " + episodes, if(pages, (progress / pages * 100).round() + "%", ""))';

const top = (folder: string, more = "", names = "") => `filters:
  and:
    - file.inFolder(${JSON.stringify(folder)})
    - or:
${KINDS.map((k) => `        - note.type == "${k}"\n`).join("")}formulas:
  by: '${BY}.flat().filter(value).join(", ")'
${more}properties:
  file.name:
    displayName: Title
  formula.by:
    displayName: By
${names}views:
  - type: raf-shelf
    name: Shelf
    groupBy:
      property: note.type
      direction: ASC
    sort:
      - property: note.added
        direction: DESC
`;

const baseFile = (folder: string): string => said(`${top(folder, `  ${READ}\n`, "  formula.read:\n    displayName: Read\n")}${KINDS.map(shelf).join("")}  - type: table
    name: Everything
    order:
      - file.name
      - formula.by
      - note.type
      - note.status
      - formula.read
      - note.rating
      - note.year
      - note.format
      - note.price
      - note.bought
    sort:
      - property: note.title
        direction: ASC
`);

const GOODS = `  note.stock:
    displayName: In stock
  note.sellPrice:
    displayName: Sell price
  note.buyPrice:
    displayName: Buy price
`;
const stockTable = (name: string, filter = "") => `  - type: table
    name: ${name}
${filter}    order:
      - file.name
      - formula.by
      - note.type
      - note.stock
      - note.sellPrice
      - note.buyPrice
      - note.format
    sort:
      - property: note.stock
        direction: ASC
`;
/** The folder for what was sold out. */
const OLD = "Old stock";
const OLD_VIEW = `  - type: raf-shelf
    name: ${OLD}
    old: true
    filters:
      and:
        - file.folder.endsWith("/${OLD}")
    sort:
      - property: note.title
        direction: ASC
`;
const withOld = (text: string): string => (text.includes(`endsWith("/${OLD}")`) || !/^views:/m.test(text) ? text : `${text.trimEnd()}\n${said(OLD_VIEW)}`);
const STOCK = stockTable("Stock") + stockTable("Out of stock", "    filters:\n      and:\n        - note.stock <= 0\n");

/** The same shelf without anything about reading, and with tables for the stock. */
export const stockBase = (folder: string): string =>
  said(top(folder, "", GOODS) + KINDS.map((k) => shelf(k).replace(/ {4}groupBy:\n.*\n.*\n/, "")).join("") + STOCK + OLD_VIEW);

/** After a library got another use. What the user changed in it stays. */
export function fitBase(text: string, folder: string, inventory: boolean): string {
  const now = inventory ? stockBase(folder) : baseFile(folder);
  const tables = inEach(() => said(STOCK));
  if (inEach(() => (inventory ? baseFile(folder) : stockBase(folder))).some((made) => made.trim() === text.trim())) return now;
  if (!inventory) return [...tables, ...inEach(() => said(OLD_VIEW))].reduce((all, view) => all.replace(view, ""), text);
  return text === now || tables.some((stock) => text.includes(stock.split("\n")[1])) || !/^views:/m.test(text) ? text : withOld(`${text.trimEnd()}\n${said(STOCK)}`);
}

export const ordersBase = (folder: string): string => said(`filters:
  and:
    - file.inFolder(${JSON.stringify(folder)})
    - note.type == "order"
properties:
  note.title:
    displayName: Order
  note.count:
    displayName: Items
  note.items:
    displayName: Sold
  note.vat:
    displayName: VAT
  note.transfer:
    displayName: Bank transfer
views:
${[["Orders", ""], ["Unpaid", "    filters:\n      and:\n        - note.status == \"unpaid\"\n"]].map(([name, filter]) => `  - type: table
    name: ${name}
${filter}    order:
      - file.name
      - note.date
      - note.items
      - note.total
      - note.vat
      - note.cash
      - note.card
      - note.transfer
      - note.other
      - note.due
      - note.status
      - note.customer
      - note.seller
    sort:
      - property: note.date
        direction: DESC
`).join("")}`);
