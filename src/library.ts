import { App, getFrontMatterInfo, normalizePath, TAbstractFile, TFile, TFolder } from "obsidian";
import { BookData, codeOf, compact, fold, toEan13, toIsbn13 } from "./book";
import type { Entry } from "./export";
import { request } from "./http";
import { bodyFor, changesFor, Clash, Incoming, putUnder, roleOf, statusFor, toBook } from "./import";
import { copiesOf, Kind, KIND, toKind } from "./kinds";
import { LibraryConfig, MAIN, TEMPLATES } from "./libraries";
import { Label, labelProps } from "./labels";
import { completeHit, lookupCode, LookupOptions, SearchHit, SourceReport } from "./lookup";
import type { RafSettings } from "./settings-data";
import { BookRecord, Index, Props, safeName, same, stampOf } from "./sync-core";
import { applyTemplate, itemProps, joinNote, render, splitNote, STARTER_TEMPLATES, today } from "./template";

export type AddState = "added" | "exists" | "missing" | "failed";
/** What happened to one thing from a file. */
export interface BringResult {
  state: "added" | "changed" | "same" | "missing" | "failed";
  file?: TFile;
  title: string;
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
  barcode: string | null;
}

/** Travels in place of a cover's path, because the other device may use another folder. */
const COVER = "raf-cover:";

export function bookId(props: Props | undefined | null): string | null {
  const kind = toKind(props?.type);
  if (!props || !kind) return null;
  const code = codeIn(props, kind);
  if (code) return code;
  if (typeof props.bookId === "string" && props.bookId) return props.bookId;
  return `t:${kind === "book" ? "" : `${kind}:`}${fold(String(props.title ?? ""))}|${fold(creators(props, kind)[0] ?? "")}`;
}

const codeIn = (props: Props, kind: Kind): string | null => (kind === "book" ? toIsbn13(props.isbn) : null) ?? toEan13(props.barcode);

export const creators = (props: Props, kind: Kind): string[] =>
  [props[KIND[kind].creator]].flat().filter((c) => typeof c === "string" || typeof c === "number").map(String);

export class Library {
  /** Book id to its note. Rebuilt when asked for after something changed. */
  private index: Map<string, TFile> | null = null;
  /** The same notes by type and title, and by barcode. */
  private titles = new Map<string, TFile[]>();
  private barcodes = new Map<string, TFile>();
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

  constructor(private app: App, private settings: () => RafSettings, private lookup: () => LookupOptions, private config: () => LibraryConfig = () => settings().libraries[0], readonly id = MAIN) {}

  get name(): string {
    return this.config().name;
  }
  get syncs(): boolean {
    return this.config().sync;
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

  changed(): void {
    this.index = null;
  }

  books(): Map<string, TFile> {
    if (this.index) return this.index;
    const index = new Map<string, TFile>();
    this.titles.clear();
    this.barcodes.clear();
    const put = (id: string, file: TFile, facts: Facts) => {
      index.set(id, file);
      this.titles.set(facts.title, [...(this.titles.get(facts.title) ?? []), file]);
      if (facts.barcode && !this.barcodes.has(facts.barcode)) this.barcodes.set(facts.barcode, file);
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
      facts = { id: bookId(props), title: `${String(props.type)}|${fold(String(props.title ?? ""))}`, barcode: toEan13(props.barcode) };
      this.known.set(props, facts);
    }
    return facts;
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
      const starters = new Set([...Object.values(STARTER_TEMPLATES), baseFile(old), baseFile(now)]);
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
      await vault.process(f, (s) =>
        s.replace(/(\[\[)([^\]|#\n]+)/g, (all, open: string, link: string) => (target(link) ? open + (target(link) as string) : all))
          .replace(/(\]\(<?)([^)>#\s]+)/g, (all, open: string, link: string) => {
            const to = target(safeDecode(link));
            return to ? open + encodeURI(to) : all;
          })
      );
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
  private byCode(code: string | undefined): TFile | undefined {
    if (!code) return undefined;
    return this.books().get(code) ?? this.barcodes.get(code);
  }

  find(book: BookData): TFile | undefined {
    this.books();
    const code = codeOf(book);
    const known = this.byCode(book.isbn) ?? this.byCode(book.barcode);
    if (known) return known;
    const kind = book.kind ?? "book";
    const author = fold(book.authors?.[0] ?? "");
    return this.titles.get(`${kind}|${fold(book.title ?? "")}`)?.find((f) => {
      const p = this.props(f) ?? [...this.recent.values()].find((r) => r.file === f)?.props;
      if (!p) return false;
      // Another code is another edition, so names only count when one of the two has none.
      if (code && codeIn(p, kind)) return false;
      if (kind === "movie" && book.year && Number(p.year) && Math.abs(book.year - Number(p.year)) > 1) return false;
      const theirs = fold(creators(p, kind)[0] ?? "");
      // Film searches often leave the director out.
      return theirs === author || (kind === "movie" && (!author || !theirs));
    });
  }

  /**
   * Looks up an ISBN or barcode and adds what it is, with labels such as the column it stands in.
   * Something that is there already gets the labels too, so scanning is also how to move things.
   */
  async addCode(code: string, template?: string, labels: Label[] = [], another = this.settings().countCopies): Promise<AddResult> {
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
  async addCopy(file: TFile, by = 1, labels: Label[] = []): Promise<number> {
    let n = 1;
    await this.app.fileManager.processFrontMatter(file, (fm: Props) => {
      n = Math.max(1, copiesOf(fm) + by);
      if (n > 1) fm.copies = n;
      else delete fm.copies;
      // It may stand somewhere else than the first one, so both places are kept.
      for (const [k, v] of Object.entries(labelProps(labels))) {
        const have = [fm[k]].flat().filter((x) => x !== null && x !== undefined && x !== "");
        if (!have.some((x) => String(x) === String(v))) fm[k] = have.length ? [...have, v] : v;
      }
    });
    return n;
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
    if (item.code && (lookUp || !own.title)) {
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
    return { state: "added", file, title: book.title };
  }

  findIncoming(item: Incoming): TFile | undefined {
    const id = item.props.bookId;
    return (typeof id === "string" ? this.books().get(id) : undefined) ?? this.find(toBook(item));
  }

  private async complete(file: TFile, item: Incoming, how: Clash): Promise<BringResult> {
    const title = this.title(file);
    if (how === "skip") return { state: "same", file, title };
    if (how === "copy") return { state: "changed", file, title: `${title} (${await this.addCopy(file, copiesOf(item.props))} copies)` };
    const before = await this.app.vault.read(file);
    const picture = item.picture && (how === "update" || !splitNote(before).props.cover) ? await this.saveImage(item.picture.slice().buffer as ArrayBuffer, title) : undefined;
    await this.app.vault.process(file, (note) => {
      const { props, body } = splitNote(note);
      const changes = { ...changesFor(props, item, how), ...(picture ? { cover: picture } : {}) };
      const text = putUnder(putUnder(body, "Review", item.review), "Notes", item.notes);
      return Object.keys(changes).length || text !== body ? joinNote({ ...props, ...changes }, text) : note;
    });
    return { state: (await this.app.vault.read(file)) === before ? "same" : "changed", file, title };
  }

  /** `image` is a cover the user chose, and `item` has what a file says about it besides. */
  async add(book: BookData, template?: string, image?: Picture, item?: Incoming): Promise<AddResult> {
    const have = this.find(book);
    if (have) return { state: "exists", file: have, title: this.title(have) };
    const kind = book.kind ?? "book";
    const own = codeOf(book) ? undefined : typeof item?.props.bookId === "string" ? item.props.bookId : crypto.randomUUID();
    const cover = image ? await this.saveImage(image, book.title ?? "") : await this.saveCover(book, own);
    let note = render(await this.readTemplate(template ?? this.templateFor(kind)), book, cover);
    if (own || item) {
      const { props, body } = splitNote(note);
      note = joinNote({ ...props, ...item?.props, type: kind, ...(own ? { bookId: own } : {}) }, item ? bodyFor(item, body) : body);
    }
    const file = await this.make(() => this.find(book), kind, book.title ?? "", book.authors?.[0], note);
    if (file.old) return { state: "exists", file: file.old, title: this.title(file.old) };
    return { state: "added", file: file.made, title: book.title };
  }

  private make(existing: () => TFile | undefined, kind: Kind, title: string, author: string | undefined, note: string): Promise<{ old?: TFile; made?: TFile }> {
    const work = this.making.then(async () => {
      await this.setUp();
      await this.ensureFolder(this.folderOf(kind));
      const old = existing();
      if (old) return { old };
      const made = await this.app.vault.create(this.freePath(kind, title, author), note);
      this.remember(splitNote(note).props, made);
      return { made };
    });
    this.making = work.catch(() => undefined);
    return work;
  }

  private folderOf(kind: Kind): string {
    return `${this.folder}/${KIND[kind].many}`;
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
    const code = codeIn(before, toKind(before.type) ?? "book");
    if (!code) throw new Error("This one has no ISBN or barcode to look up");
    const { book } = await lookupCode(code, this.lookup());
    if (!book.title) throw new Error("No source knows this one");
    const cover = before.cover ? undefined : await this.saveCover(book);
    let added = 0;
    await this.app.fileManager.processFrontMatter(file, (fm: Props) => {
      for (const [k, v] of Object.entries(compact(itemProps(book, cover) as unknown as BookData))) {
        if (fm[k] === undefined || fm[k] === null || fm[k] === "") {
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
        if (typeof fm.pages === "number") fm.progress = fm.pages;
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
    return {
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
      for (const [k, v] of Object.entries(itemProps(book, cover))) {
        if (k === "type" || k === "added" || (k === "cover" && image === undefined)) continue;
        if (v === undefined || v === "" || (Array.isArray(v) && !v.length)) delete fm[k];
        else fm[k] = v;
      }
    });
  }

  // Templates

  templateNames(): string[] {
    const folder = this.app.vault.getAbstractFileByPath(this.templates);
    const own = folder instanceof TFolder ? folder.children.filter((f): f is TFile => f instanceof TFile && f.extension === "md") : [];
    return (own.length ? own.map((f) => f.basename) : Object.keys(STARTER_TEMPLATES)).sort();
  }

  templateFile(name: string): TFile | null {
    return this.app.vault.getFileByPath(`${this.templates}/${name}.md`);
  }

  private async readTemplate(name: string): Promise<string> {
    const file = this.templateFile(name);
    return file ? this.app.vault.read(file) : (STARTER_TEMPLATES[name] ?? STARTER_TEMPLATES.Book);
  }

  async useTemplate(file: TFile, name: string): Promise<void> {
    const cover = this.props(file)?.cover;
    const rendered = render(await this.readTemplate(name), this.read(file), typeof cover === "string" ? cover : undefined);
    await this.app.vault.process(file, (note) => applyTemplate(note, rendered));
  }

  // Files

  /** Creates the folders, starter templates and Library.base if they aren't there. */
  async setUp(): Promise<void> {
    const { vault } = this.app;
    const fresh = !(await vault.adapter.exists(this.templates));
    await this.ensureFolder(this.templates);
    if (fresh) for (const [name, text] of Object.entries(STARTER_TEMPLATES)) await this.createMissing(`${this.templates}/${name}.md`, () => vault.create(`${this.templates}/${name}.md`, text));
    await this.createMissing(this.basePath, () => vault.create(this.basePath, baseFile(this.folder)));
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

  private freePath(kind: Kind, title: string, author?: string): string {
    const taken = new Set(this.app.vault.getAllLoadedFiles().map((f) => f.path.toLowerCase()));
    const name = safeName(title);
    const options = [name, ...(author ? [safeName(`${name} (${author})`)] : [])];
    for (let n = 2; ; n++) {
      for (const o of options.splice(0)) {
        const path = `${this.folderOf(kind)}/${o}.md`;
        if (!taken.has(path.toLowerCase())) return path;
      }
      options.push(`${name} ${n}`);
    }
  }

  /** `own` tells apart two things with the same name and no code. */
  private async saveCover(book: BookData, own = ""): Promise<string | undefined> {
    const urls = book.covers ?? (book.cover ? [book.cover] : []);
    if (!this.settings().downloadCovers) return urls[0];
    let unreachable: string | undefined;
    for (const url of urls.slice(0, 5)) {
      try {
        const res = await request({ url }, 15_000);
        const ext = res.status < 400 ? imageType(res.arrayBuffer) : null;
        if (!ext) continue;
        return coverLink(await this.writeCover(`${codeOf(book) ?? `${shortName(book.title ?? "")} ${own.slice(0, 8)}`}.${ext}`, res.arrayBuffer));
      } catch {
        unreachable ??= url; // Try the next source's cover.
      }
    }
    // Shown from the web instead, once there is a connection.
    return unreachable;
  }

  /** Saves a cover the user chose, always as a new file, so the other device can tell it from the old one. */
  private async saveImage(image: Picture, title: string): Promise<string> {
    if (typeof image === "string") return (await this.saveCover({ source: "", title, cover: image }, crypto.randomUUID())) ?? image;
    return coverLink(await this.writeCover(`${shortName(title)} ${crypto.randomUUID().slice(0, 8)}.jpg`, image));
  }

  /** Never replaces an image that is already there. */
  async writeCover(name: string, data: ArrayBuffer): Promise<string> {
    const path = `${this.covers}/${name}`;
    await this.ensureFolder(this.covers);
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
    if (typeof props.cover === "string") {
      const local = props.cover.match(/^!?\[\[(.+?)(\|.*)?\]\]$/)?.[1];
      if (local?.startsWith(`${this.covers}/`)) props.cover = COVER + local.slice(this.covers.length + 1);
    }
    return { id, name: file.basename, props, body, mtime: file.stat.mtime };
  }

  async stamps(): Promise<Index> {
    const out: Index = {};
    for (const id of this.books().keys()) {
      const r = await this.record(id).catch(() => null); // A note with broken properties is left alone.
      if (r) out[id] = stampOf(r);
    }
    return out;
  }

  /**
   * Saves a synced book. `combine` gets the note as it is at that very moment, so nothing typed meanwhile is lost.
   * `was` is the id it had before, if it changed. Also returns the name of a cover that is missing here.
   */
  async save(theirs: BookRecord, combine: (mine: BookRecord) => BookRecord, was?: string): Promise<{ saved: BookRecord; changed: boolean; missing: string | null }> {
    const existing = () => this.books().get(theirs.id) ?? (was ? this.books().get(was) : undefined);
    const file = existing() ?? (await this.make(existing, toKind(theirs.props.type) ?? "book", theirs.name, undefined, joinNote(this.localProps(theirs), theirs.body))).old;
    let saved = theirs;
    let changed = true;
    if (file) {
      await this.app.vault.process(file, (note) => {
        const mine = this.toRecord(theirs.id, file, note);
        saved = combine(mine);
        changed = !same(stampOf(saved), stampOf(mine));
        return changed ? joinNote(this.localProps(saved), saved.body) : note;
      });
      const [old, id] = [bookId(this.props(file)), bookId(saved.props)];
      if (old && id && old !== id) this.renamed.set(file, { old, id });
    }
    this.changed();
    const name = sentCover(saved.props);
    const missing = changed && name && !(await this.app.vault.adapter.exists(`${this.covers}/${name}`)) ? name : null;
    return { saved, changed, missing };
  }

  private localProps(props: BookRecord): Props {
    const name = sentCover(props.props);
    return name ? { ...props.props, cover: coverLink(`${this.covers}/${name}`) } : props.props;
  }

  /** Whether a note is still there but can't be recognised, for example because its properties have a typing mistake. */
  unreadable(file: TFile): boolean {
    return this.app.vault.getFileByPath(file.path) === file && this.owns(file) && !bookId(this.props(file));
  }

  async trash(id: string): Promise<void> {
    const file = this.books().get(id);
    if (file) await this.app.fileManager.trashFile(file);
    this.changed();
  }

  async readCover(name: string): Promise<ArrayBuffer | null> {
    const file = coverName(name) && this.app.vault.getFileByPath(`${this.covers}/${name}`);
    return file ? this.app.vault.readBinary(file) : null;
  }
}

/** An image, or the web address of one. */
export type Picture = ArrayBuffer | string;

const coverLink = (path: string) => `[[${path}]]`;
const shortName = (title: string) => safeName(title).slice(0, 60).trim();
const sentCover = (props: Props): string | null =>
  typeof props.cover === "string" && props.cover.startsWith(COVER) ? coverName(props.cover.slice(COVER.length)) : null;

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

const safeDecode = (s: string): string => {
  try {
    return decodeURI(s);
  } catch {
    return s;
  }
};

const baseFile = (folder: string): string => `filters:
  and:
    - file.inFolder(${JSON.stringify(folder)})
    - or:
        - note.type == "book"
        - note.type == "movie"
        - note.type == "music"
formulas:
  by: '[note.authors, note.directors, note.artists].flat().filter(value).join(", ")'
  read: if(pages, (progress / pages * 100).round() + "%", "")
properties:
  file.name:
    displayName: Title
  formula.by:
    displayName: By
  formula.read:
    displayName: Read
views:
  - type: raf-shelf
    name: Shelf
    groupBy:
      property: note.type
      direction: ASC
    sort:
      - property: note.added
        direction: DESC
${shelf("book")}${shelf("movie")}${shelf("music")}  - type: table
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
    sort:
      - property: note.title
        direction: ASC
`;
